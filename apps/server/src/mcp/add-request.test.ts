/**
 * Service-layer tests for the add-request flow (issue #218, M16 slice D):
 * the orchestration behind the add_series / add_movie tools against fake
 * stores and providers — the same fake-seam discipline as the TV refresh
 * tests. The load-bearing branches are the idempotent re-add (no provider
 * spend, no re-seed), the seeding cut short by the provider, unmatched
 * library rows with the same title, the unique-index conflict race, the movie collection
 * resolution, and the provider-gap anomaly during seeding. The tool-layer
 * role gate and reason-code mapping are tools.test.ts's job; the wire
 * registration is routes.test.ts's job.
 *
 * The music and books adds (issue #219, slice D2) follow the same
 * discipline: the self-healing re-seed (neither module has a refresh sweep
 * to backstop a cut-short seed), the single-author rule with its
 * ambiguous_author answer, and the year-proof conflict rule the movie add
 * shares.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  BooksMetadataError,
  type BooksAddStore,
  type BooksTrackedAuthorInsert,
  type BooksTrackedBookInsert,
  type TrackedBook,
} from '@mediarr/module-books';
import type {
  MovieAddStore,
  MovieDetailRow,
  MovieMetadataValues,
  MovieRefreshStore,
  MovieRow,
  MovieTrackedInsert,
} from '@mediarr/module-movies';
import {
  MusicMetadataError,
  type MusicAddStore,
  type MusicMetadataProvider,
  type MusicSeededAlbumInsert,
  type MusicTrackedArtistInsert,
  type TrackedAlbum,
} from '@mediarr/module-music';
import {
  TvMetadataError,
  type TvAddStore,
  type TvRefreshStore,
  type TvSeriesDetailRow,
  type TvTrackedSeriesInsert,
} from '@mediarr/module-tv';
import type { BookWorkMetadata, MusicReleaseGroupRef } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import {
  createAddRequestService,
  type AddRequestDeps,
  type BookAuthorDetail,
  type BookBookDetail,
  type MusicArtistDetail,
} from './add-request.js';

// RFC-4122 v4-shaped ids, same convention as the other MCP tests.
const SERIES_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const MOVIE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const ARTIST_ID = 'a9b8c7d6-e5f4-4a3b-8c1d-2e3f4a5b6c7d';
const AUTHOR_ID = 'b8c7d6e5-f4a3-4b2c-9d1e-2f3a4b5c6d7e';
const BOOK_ID = 'c7d6e5f4-a3b2-4c1d-8e9f-0a1b2c3d4e5f';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');
const CREATED_AT_ISO = '2026-01-01T00:00:00.000Z';
// Provider keys in the shapes the modules guard: MBIDs are UUIDs (#39),
// OpenLibrary keys are bare OLIDs with an entity-type suffix (#43).
const ARTIST_MBID = 'd6e5f4a3-b2c1-4d0e-9f8a-1b2c3d4e5f60';
const AUTHOR_KEY = 'OL26320A';
const WORK_KEY = 'OL26320W';

function seriesDetail(id = SERIES_ID): TvSeriesDetailRow {
  return {
    series: {
      id,
      title: 'Severance',
      tmdbId: 95557,
      monitored: true,
      qualityProfileId: null,
      qualityProfileName: null,
      overview: null,
      posterUrl: null,
      backdropPath: null,
      mediaItemId: null,
      mediaItemBackdropKey: null,
      coverVersion: null,
      backdropVersion: null,
      status: 'Returning Series',
      network: null,
      firstAiredAt: null,
      path: null,
    },
    stats: { total: 0, aired: 0, withFile: 0, missing: 0 },
    bestQuality: null,
    episodes: [],
  };
}

function movieDetail(id = MOVIE_ID): MovieDetailRow {
  return {
    id,
    tmdbId: 27205,
    title: 'Inception',
    sortTitle: null,
    overview: null,
    posterUrl: null,
    backdropPath: null,
    year: 2010,
    theatricalReleaseDate: null,
    digitalReleaseDate: null,
    physicalReleaseDate: null,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    mediaItemBackdropKey: null,
    coverVersion: null,
    backdropVersion: null,
    filePath: null,
    quality: null,
    createdAt: CREATED_AT,
    qualityProfileName: null,
    collectionId: null,
    collectionName: null,
    collectionMonitored: null,
  };
}

/** The provider answers the add flow's two calls: the lookup and the seed. */
function tvSeriesMeta() {
  return {
    tmdbId: 95557,
    title: 'Severance',
    overview: 'Four colleagues memory-altered at a shadowy corporation.',
    posterUrl: 'https://tmdb.example/severance.jpg',
    backdropUrl: null,
    backdropPath: null,
    firstAiredAt: '2020-03-03',
    status: 'Returning Series',
    network: 'Apple TV+',
    seasons: [
      { seasonNumber: 0, episodeCount: 1 },
      { seasonNumber: 1, episodeCount: 2 },
    ],
  };
}

function tvEpisode(seasonNumber: number, episodeNumber: number) {
  return {
    seasonNumber,
    episodeNumber,
    title: `Episode ${episodeNumber}`,
    overview: null,
    airDate: '2020-03-03',
    stillUrl: null,
  };
}

function movieMeta() {
  return {
    tmdbId: 27205,
    title: 'Inception',
    overview: 'A thief who steals secrets dreams them.',
    posterUrl: 'https://tmdb.example/inception.jpg',
    backdropUrl: null,
    backdropPath: null,
    releaseDate: '2010-07-16',
    runtimeMinutes: 148,
    genres: ['Science Fiction', 'Action'],
    collection: null,
  };
}

/** The music provider answers the add flow's lookup and its seed refs. */
function musicArtistMeta() {
  return {
    artistMbid: ARTIST_MBID,
    name: 'Radiohead',
    sortName: null,
    disambiguation: null,
    type: 'Group',
    country: 'GB',
    beginDate: '1992',
    // A lookup's list is capped, so the seeding must not read it.
    releases: [],
  };
}

function releaseGroup(overrides: Partial<MusicReleaseGroupRef> = {}): MusicReleaseGroupRef {
  return {
    releaseGroupId: 'rg-1',
    title: 'Pablo Honey',
    disambiguation: null,
    primaryType: 'Album',
    firstReleaseYear: 1993,
    firstReleaseDate: null,
    ...overrides,
  };
}

function discography(): MusicReleaseGroupRef[] {
  return [
    releaseGroup(),
    releaseGroup({ releaseGroupId: 'rg-2', title: 'OK Computer', firstReleaseYear: 1997 }),
  ];
}

/** A music provider over the fixtures; each test overrides what it drives. */
type MusicSource = AddRequestDeps['musicMetadataProvider'];

function musicProvider(overrides: Partial<MusicSource> = {}): MusicSource {
  return {
    findAlbum: async () => {
      throw new MusicMetadataError('not_found');
    },
    searchArtists: async () => [],
    getArtist: async () => musicArtistMeta(),
    searchReleaseGroups: async () => [],
    listReleaseGroups: async () => discography(),
    getAlbum: async () => null,
    getRelease: async () => null,
    ...overrides,
  };
}

function bookAuthorMeta() {
  return {
    authorKey: AUTHOR_KEY,
    name: 'Ursula K. Le Guin',
    personalName: null,
    alternateNames: [],
    birthDate: null,
    deathDate: null,
    works: [
      { workKey: 'OL9331W', title: 'A Wizard of Earthsea', coverImageUrl: null },
      { workKey: 'OL9332W', title: 'The Left Hand of Darkness', coverImageUrl: null },
    ],
  };
}

function bookWorkMeta(overrides: Partial<BookWorkMetadata> = {}): BookWorkMetadata {
  return {
    workKey: WORK_KEY,
    title: 'A Wizard of Earthsea',
    firstPublishYear: 1968,
    firstPublishDate: null,
    coverImageUrl: null,
    authors: [{ authorKey: AUTHOR_KEY }],
    ...overrides,
  };
}

function musicArtistDetail(id = ARTIST_ID): MusicArtistDetail {
  return {
    artist: {
      id,
      artistMbid: ARTIST_MBID,
      name: 'Radiohead',
      sortName: null,
      monitored: true,
      path: null,
      qualityProfileId: null,
      mediaItemId: null,
      artworkVersion: null,
      albumCover: null,
      mediaItemThumbKey: null,
      createdAt: CREATED_AT,
    },
    albums: [],
  };
}

function bookAuthorDetail(id = AUTHOR_ID): BookAuthorDetail {
  return {
    author: {
      id,
      authorKey: AUTHOR_KEY,
      name: 'Ursula K. Le Guin',
      sortName: null,
      monitored: true,
      path: null,
      qualityProfileId: null,
      createdAt: CREATED_AT_ISO,
    },
    books: [],
  };
}

function bookBookDetail(id = BOOK_ID): BookBookDetail {
  return {
    book: {
      id,
      authorId: AUTHOR_ID,
      title: 'A Wizard of Earthsea',
      workKey: WORK_KEY,
      year: 1968,
      monitored: true,
      createdAt: CREATED_AT_ISO,
    },
    authorName: 'Ursula K. Le Guin',
    qualityProfileName: null,
    coverUrl: null,
    editions: [],
  };
}

/**
 * The add store with the real store's conflict semantics: the unique index
 * on tmdb_id makes a second insert for the same id a no-op (null), never a
 * crash — the race the service answers with the winner's row.
 */
function fakeTvAddStore() {
  const state = {
    rows: new Map<number, { id: string; title: string }>(),
    /** Title-only rows: tracked, but never matched to the provider. */
    unmatched: [] as { id: string; title: string }[],
    inserts: [] as TvTrackedSeriesInsert[],
  };
  let nextId = 0;
  const store: TvAddStore = {
    async findByTmdbId(tmdbId) {
      const row = state.rows.get(tmdbId);
      return row === undefined ? null : { id: row.id };
    },
    async insertTracked(row) {
      state.inserts.push(row);
      if (state.rows.has(row.tmdbId)) {
        return null;
      }
      nextId += 1;
      const created = { id: `series-${nextId}`, title: row.title };
      state.rows.set(row.tmdbId, created);
      return { id: created.id };
    },
    async findUnmatchedByTitle(title) {
      return state.unmatched.filter((row) => row.title === title).map(({ id }) => ({ id }));
    },
  };
  return { store, state };
}

/** The import store's title lookup and set-when-null id write. */
function fakeMovieImportStore() {
  const state = { rows: [] as (MovieRow & { title: string })[] };
  const store: AddRequestDeps['movieImportStore'] = {
    async findMoviesByTitle(title) {
      return state.rows.filter((row) => row.title === title);
    },
    async backfillMovieTmdbId(movieId, tmdbId) {
      const row = state.rows.find((movie) => movie.id === movieId);
      if (row === undefined || row.tmdbId !== null) {
        return false;
      }
      row.tmdbId = tmdbId;
      return true;
    },
  };
  return { store, state };
}

function fakeMovieAddStore() {
  const state = {
    rows: new Map<number, { id: string }>(),
    inserts: [] as MovieTrackedInsert[],
  };
  let nextId = 0;
  const store: MovieAddStore = {
    async findByTmdbId(tmdbId) {
      const row = state.rows.get(tmdbId);
      return row === undefined ? null : { id: row.id };
    },
    async insertTracked(row) {
      state.inserts.push(row);
      if (state.rows.has(row.tmdbId)) {
        return null;
      }
      nextId += 1;
      const created = { id: `movie-${nextId}` };
      state.rows.set(row.tmdbId, created);
      return { id: created.id };
    },
  };
  return { store, state };
}

/**
 * The refresh store's stateful half: seasons and episodes the seeding
 * writes, plus the series-level metadata writes. The sweep-only surface
 * (list/match/adopt) is stubbed — the add flow never calls it.
 */
function fakeTvRefreshStore() {
  const state = {
    seasons: [] as { id: string; seriesId: string; seasonNumber: number }[],
    episodes: [] as {
      id: string;
      seasonId: string;
      episodeNumber: string;
      title: string | null;
      airDate: Date | null;
      stillUrl: string | null;
      providerCreated: boolean;
      monitored: boolean;
    }[],
    seriesWrites: [] as { id: string; values: object }[],
    adopted: [] as { id: string; tmdbId: number }[],
  };
  // Per-prefix counters, so season and episode ids stay intuitive.
  const counters = new Map<string, number>();
  const next = (prefix: string): string => {
    const count = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, count);
    return `${prefix}-${count}`;
  };
  const store: TvRefreshStore = {
    listIdentifiedSeries: async () => [],
    listUnmatchedMonitoredSeries: async () => [],
    async adoptSeriesTmdbId(id, tmdbId) {
      state.adopted.push({ id, tmdbId });
      return true;
    },
    async findSeason(seriesId, seasonNumber) {
      return (
        state.seasons.find(
          (season) => season.seriesId === seriesId && season.seasonNumber === seasonNumber,
        ) ?? null
      );
    },
    async createSeason(seriesId, seasonNumber) {
      const created = { id: next('season'), seriesId, seasonNumber };
      state.seasons.push(created);
      return { id: created.id };
    },
    async listEpisodes(seasonId) {
      return state.episodes
        .filter((episode) => episode.seasonId === seasonId)
        .map((episode) => ({ id: episode.id, episodeNumber: episode.episodeNumber }));
    },
    async updateEpisodeMetadata(episodeId, values) {
      const row = state.episodes.find((episode) => episode.id === episodeId);
      if (row === undefined) {
        throw new Error('updateEpisodeMetadata: no such episode');
      }
      if (values.title !== undefined) row.title = values.title;
      if (values.airDate !== undefined) row.airDate = values.airDate;
      if (values.stillUrl !== undefined) row.stillUrl = values.stillUrl;
    },
    async insertEpisode(row) {
      state.episodes.push({
        id: next('episode'),
        seasonId: row.seasonId,
        episodeNumber: row.episodeNumber,
        title: row.title,
        airDate: row.airDate,
        stillUrl: row.stillUrl,
        providerCreated: row.providerCreated,
        monitored: row.monitored ?? true,
      });
    },
    async purgeStaleProviderEpisodes() {
      return 0;
    },
    async updateSeriesMetadata(id, values) {
      state.seriesWrites.push({ id, values });
    },
  };
  return { store, state };
}

function fakeMovieRefreshStore() {
  const state = {
    collections: [] as { id: string; tmdbId: number; name: string }[],
    created: [] as { tmdbId: number; name: string }[],
    updates: [] as { id: string; values: MovieMetadataValues }[],
  };
  let nextId = 0;
  const store: MovieRefreshStore = {
    listIdentifiedMovies: async () => [],
    async findCollectionByTmdbId(tmdbId) {
      return state.collections.find((collection) => collection.tmdbId === tmdbId) ?? null;
    },
    async createCollection(row) {
      state.created.push(row);
      nextId += 1;
      const created = { id: `collection-${nextId}`, tmdbId: row.tmdbId, name: row.name };
      state.collections.push(created);
      return created;
    },
    async updateMovieMetadata(id, _tmdbId, values) {
      state.updates.push({ id, values });
      return true;
    },
  };
  return { store, state };
}

/**
 * The music add store with the real store's conflict semantics: the unique
 * index on artist_mbid makes a second insert for the same id a no-op
 * (null), and the recorded album rows back the seed's release-group dedupe.
 */
function fakeMusicAddStore() {
  const state = {
    rows: new Map<string, { id: string; name: string }>(),
    /** Name-only rows: tracked, but never matched to the provider. */
    unmatched: [] as { id: string; name: string }[],
    inserts: [] as MusicTrackedArtistInsert[],
    albums: [] as MusicSeededAlbumInsert[],
    /** Albums the import created before the add. */
    owned: [] as (TrackedAlbum & { artistId: string })[],
  };
  let nextId = 0;
  const store: MusicAddStore = {
    async findByMbid(artistMbid) {
      const row = state.rows.get(artistMbid);
      return row === undefined ? null : { id: row.id };
    },
    async findUnmatchedByName(name) {
      return state.unmatched.filter((row) => row.name === name).map(({ id }) => ({ id }));
    },
    isArtistMonitored: async () => true,
    async insertTracked(row) {
      state.inserts.push(row);
      if (state.rows.has(row.artistMbid)) {
        return null;
      }
      nextId += 1;
      const created = { id: `artist-${nextId}`, name: row.name };
      state.rows.set(row.artistMbid, created);
      return { id: created.id };
    },
    async listAlbums(artistId) {
      return [
        ...state.owned,
        ...state.albums.map((album, index) => ({ ...album, id: `album-${index}`, year: null })),
      ].filter((album) => album.artistId === artistId);
    },
    async insertSeededAlbum(row) {
      state.albums.push(row);
    },
  };
  return { store, state };
}

/** The import store's set-when-null MBID write, for matched unmatched rows. */
function fakeMusicImportStore() {
  const state = {
    rows: [] as { id: string; name: string; artistMbid: string | null }[],
    albumIds: [] as { albumId: string; releaseGroupId: string }[],
  };
  const store: AddRequestDeps['musicImportStore'] = {
    async backfillArtistMbid(artistId, artistMbid) {
      const row = state.rows.find((artist) => artist.id === artistId);
      if (row === undefined || row.artistMbid !== null) {
        return false;
      }
      row.artistMbid = artistMbid;
      return true;
    },
    async replaceArtistMbid(artistId, artistMbid) {
      const row = state.rows.find((artist) => artist.id === artistId);
      const isHeld = state.rows.some(
        (artist) => artist.id !== artistId && artist.artistMbid === artistMbid,
      );
      if (row === undefined || isHeld) {
        return false;
      }
      row.artistMbid = artistMbid;
      return true;
    },
    async backfillAlbumReleaseGroupId(albumId, releaseGroupId) {
      state.albumIds.push({ albumId, releaseGroupId });
      return true;
    },
  };
  return { store, state };
}

/**
 * The books add store with the real store's semantics: unique indexes on
 * author_key and work_key make conflicting inserts no-ops, and the
 * unmatched-book rows carry the year the conflict rule proves with.
 */
function fakeBooksAddStore() {
  const state = {
    authors: new Map<string, { id: string; name: string }>(),
    /** Authors the import created: it writes no keys. */
    unmatchedAuthors: [] as { id: string; name: string; authorKey: string | null }[],
    unmonitoredAuthors: new Set<string>(),
    books: new Map<string, { id: string; authorId: string }>(),
    unmatchedBooks: [] as (TrackedBook & { authorId: string })[],
    authorInserts: [] as BooksTrackedAuthorInsert[],
    bookInserts: [] as BooksTrackedBookInsert[],
  };
  let nextAuthorId = 0;
  let nextBookId = 0;
  const store: BooksAddStore = {
    async findAuthorByKey(authorKey) {
      const row = state.authors.get(authorKey);
      return row === undefined ? null : { id: row.id };
    },
    async findUnmatchedAuthorsByName(name) {
      return state.unmatchedAuthors
        .filter((author) => author.name === name && author.authorKey === null)
        .map(({ id }) => ({ id }));
    },
    async backfillAuthorKey(authorId, authorKey) {
      const row = state.unmatchedAuthors.find((author) => author.id === authorId);
      if (row === undefined || row.authorKey !== null || state.authors.has(authorKey)) {
        return false;
      }
      row.authorKey = authorKey;
      state.authors.set(authorKey, row);
      return true;
    },
    async isAuthorMonitored(authorId) {
      return !state.unmonitoredAuthors.has(authorId);
    },
    async createAuthorTracked(row) {
      state.authorInserts.push(row);
      if (state.authors.has(row.authorKey)) {
        return null;
      }
      nextAuthorId += 1;
      const created = { id: `author-${nextAuthorId}`, name: row.name };
      state.authors.set(row.authorKey, created);
      return { id: created.id };
    },
    async findBookByWorkKey(workKey) {
      const row = state.books.get(workKey);
      return row === undefined ? null : { id: row.id };
    },
    async createBookTracked(row) {
      state.bookInserts.push(row);
      if (state.books.has(row.workKey)) {
        return null;
      }
      nextBookId += 1;
      const created = { ...row, id: `book-${nextBookId}` };
      state.books.set(row.workKey, created);
      return { id: created.id };
    },
    async listBooks(authorId) {
      const added = state.bookInserts.map((row) => ({
        ...row,
        id: state.books.get(row.workKey)?.id ?? '',
      }));
      return [...state.unmatchedBooks, ...added].filter((book) => book.authorId === authorId);
    },
    async backfillBookWorkKey(bookId, workKey) {
      const row = state.unmatchedBooks.find((book) => book.id === bookId);
      if (row === undefined || row.workKey !== null || state.books.has(workKey)) {
        return false;
      }
      row.workKey = workKey;
      return true;
    },
  };
  return { store, state };
}

/**
 * The full dep set over fakes: providers answer the fixtures, the add
 * stores carry conflict semantics, the refresh stores record what the
 * seeding writes. Tests override exactly the piece they drive.
 */
function fakeDeps(overrides: Partial<AddRequestDeps> = {}) {
  const tvAdd = fakeTvAddStore();
  const movieAdd = fakeMovieAddStore();
  const movieImport = fakeMovieImportStore();
  const tvRefresh = fakeTvRefreshStore();
  const movieRefresh = fakeMovieRefreshStore();
  const musicAdd = fakeMusicAddStore();
  const musicImport = fakeMusicImportStore();
  const booksAdd = fakeBooksAddStore();
  const warn = vi.fn();
  const deps: AddRequestDeps = {
    tvMetadataProvider: {
      searchSeries: async () => [],
      getSeries: async () => tvSeriesMeta(),
      getSeasonEpisodes: async (_tmdbId, seasonNumber) =>
        seasonNumber === 0
          ? [tvEpisode(0, 1)]
          : [tvEpisode(1, 1), tvEpisode(1, 2)],
    },
    movieMetadataProvider: {
      searchMovies: async () => [],
      getMovie: async () => movieMeta(),
      findByImdbId: async () => null,
    },
    tvAddStore: tvAdd.store,
    tvRefreshStore: tvRefresh.store,
    movieAddStore: movieAdd.store,
    movieImportStore: movieImport.store,
    movieRefreshStore: movieRefresh.store,
    // The release-date country the add flow's getMovie asks for (#519).
    movieSettings: { getSettings: async () => ({ releaseDateCountry: 'US' }) },
    // MusicBrainz and OpenLibrary are anonymous: never-null providers (#219).
    musicMetadataProvider: musicProvider(),
    booksMetadataProvider: {
      searchBooks: async () => [],
      getAuthor: async () => bookAuthorMeta(),
      getWork: async () => bookWorkMeta(),
      getEdition: async () => null,
      getEditionByIsbn: async () => null,
      getWorkEditions: async () => [],
    },
    musicAddStore: musicAdd.store,
    musicImportStore: musicImport.store,
    booksAddStore: booksAdd.store,
    musicLibraryStore: { getArtistWithAlbums: async (id) => musicArtistDetail(id) },
    booksLibraryStore: {
      getAuthorWithBooks: async (id) => bookAuthorDetail(id),
      getBookWithEditions: async (id) => bookBookDetail(id),
    },
    tvSeriesStore: { getSeriesDetail: async (id) => seriesDetail(id) },
    movieLibraryStore: { getMovie: async (id) => movieDetail(id) },
    logger: { warn, error: vi.fn(), info: vi.fn() } as unknown as Logger,
    ...overrides,
  };
  return {
    deps,
    tvAdd,
    movieAdd,
    movieImport,
    tvRefresh,
    movieRefresh,
    musicAdd,
    musicImport,
    booksAdd,
    warn,
  };
}

describe('add-request service (issue #218)', () => {
  it('answers provider_not_configured when the metadata provider is not wired', async () => {
    const { deps } = fakeDeps({ tvMetadataProvider: null, movieMetadataProvider: null });
    const service = createAddRequestService(deps);

    await expect(service.addSeries({ tmdbId: 95557 })).resolves.toEqual({
      status: 'provider_not_configured',
    });
    await expect(service.addMovie({ tmdbId: 27205 })).resolves.toEqual({
      status: 'provider_not_configured',
    });
  });

  describe('add_series', () => {
    it('answers not_found when the provider does not know the id, without inserting', async () => {
      const { deps, tvAdd } = fakeDeps({
        tvMetadataProvider: {
          searchSeries: async () => [],
          getSeries: async () => null,
          getSeasonEpisodes: async () => [],
        },
      });

      await expect(createAddRequestService(deps).addSeries({ tmdbId: 999999 })).resolves.toEqual({
        status: 'not_found',
      });
      expect(tvAdd.state.inserts).toEqual([]);
    });

    it('tracks a new series and seeds its seasons and episodes through the refresh path', async () => {
      const { deps, tvAdd, tvRefresh } = fakeDeps();

      const outcome = await createAddRequestService(deps).addSeries({ tmdbId: 95557 });

      expect(outcome).toMatchObject({ status: 'tracked', created: true });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.series.id).toBe('series-1');
      expect(tvAdd.state.inserts).toEqual([
        { tmdbId: 95557, title: 'Severance', monitored: true },
      ]);
      // The seeding is the sweep's one implementation: specials first and
      // unmonitored (#297), then season 1's provider rows marked
      // providerCreated (#131).
      expect(tvRefresh.state.seasons).toEqual([
        { id: 'season-1', seriesId: 'series-1', seasonNumber: 0 },
        { id: 'season-2', seriesId: 'series-1', seasonNumber: 1 },
      ]);
      expect(tvRefresh.state.episodes).toHaveLength(3);
      expect(tvRefresh.state.episodes[0]).toMatchObject({
        seasonId: 'season-1',
        episodeNumber: '1',
        providerCreated: true,
        monitored: false,
        airDate: new Date('2020-03-03T00:00:00.000Z'),
      });
      expect(
        tvRefresh.state.episodes
          .filter((episode) => episode.seasonId === 'season-2')
          .map((episode) => episode.episodeNumber),
      ).toEqual(['1', '2']);
      for (const episode of tvRefresh.state.episodes.filter((e) => e.seasonId === 'season-2')) {
        expect(episode).toMatchObject({ providerCreated: true, monitored: true });
      }
      // The series-level backfill (#123) rides the same seeding run.
      expect(tvRefresh.state.seriesWrites).toHaveLength(1);
      expect(tvRefresh.state.seriesWrites[0]).toMatchObject({
        id: 'series-1',
        values: {
          posterUrl: 'https://tmdb.example/severance.jpg',
          status: 'Returning Series',
          network: 'Apple TV+',
          firstAiredAt: new Date('2020-03-03T00:00:00.000Z'),
        },
      });
    });

    it('keeps the add when the provider fails mid-seed, and a re-add seeds the rest', async () => {
      let failing = true;
      const { deps, tvAdd, tvRefresh, warn } = fakeDeps({
        tvMetadataProvider: {
          searchSeries: async () => [],
          getSeries: async () => tvSeriesMeta(),
          getSeasonEpisodes: async (_tmdbId, seasonNumber) => {
            if (seasonNumber === 1 && failing) {
              throw new TvMetadataError('rate_limited');
            }
            return [tvEpisode(seasonNumber, 1)];
          },
        },
      });
      const service = createAddRequestService(deps);

      // The row stands, so an error answer would tell the agent it does not.
      await expect(service.addSeries({ tmdbId: 95557 })).resolves.toMatchObject({
        status: 'tracked',
        created: true,
        episodesSeeded: false,
      });
      expect(warn).toHaveBeenCalledWith(
        { tmdbId: 95557, reason: 'rate_limited' },
        expect.any(String),
      );
      expect(tvRefresh.state.episodes).toHaveLength(1);

      await expect(service.addSeries({ tmdbId: 95557 })).resolves.toMatchObject({
        created: false,
        episodesSeeded: false,
      });

      failing = false;
      await expect(service.addSeries({ tmdbId: 95557 })).resolves.toMatchObject({
        created: false,
        episodesSeeded: true,
      });
      expect(tvRefresh.state.episodes).toHaveLength(2);
      expect(tvAdd.state.inserts).toHaveLength(1);
    });

    it('fails on a seeding error that is not the provider, and a re-add still seeds', async () => {
      const { deps, tvRefresh } = fakeDeps();
      const insertEpisode = tvRefresh.store.insertEpisode;
      tvRefresh.store.insertEpisode = async () => {
        throw new Error('db down');
      };
      const service = createAddRequestService(deps);

      await expect(service.addSeries({ tmdbId: 95557 })).rejects.toThrow('db down');

      tvRefresh.store.insertEpisode = insertEpisode;
      await expect(service.addSeries({ tmdbId: 95557 })).resolves.toMatchObject({
        created: false,
        episodesSeeded: true,
      });
      expect(tvRefresh.state.episodes).toHaveLength(3);
    });

    describe('with an unmatched library row of the same title', () => {
      const hit = (tmdbId: number, title = 'Severance') => ({
        tmdbId,
        title,
        overview: null,
        posterUrl: null,
        firstAiredAt: null,
      });
      const withHits = (hits: ReturnType<typeof hit>[], rowIds: string[]) => {
        const fakes = fakeDeps({
          tvMetadataProvider: {
            searchSeries: async () => hits,
            getSeries: async () => tvSeriesMeta(),
            getSeasonEpisodes: async (_tmdbId, seasonNumber) => [tvEpisode(seasonNumber, 1)],
          },
        });
        fakes.tvAdd.state.unmatched = rowIds.map((id) => ({ id, title: 'Severance' }));
        return fakes;
      };

      it('gives the row the id and seeds it instead of tracking the show twice', async () => {
        const { deps, tvAdd, tvRefresh } = withHits([hit(95557), hit(1, 'Severance 2')], ['old']);

        const outcome = await createAddRequestService(deps).addSeries({ tmdbId: 95557 });

        expect(outcome).toMatchObject({ status: 'tracked', created: false, episodesSeeded: true });
        expect(tvRefresh.state.adopted).toEqual([{ id: 'old', tmdbId: 95557 }]);
        expect(tvAdd.state.inserts).toEqual([]);
        expect(tvRefresh.state.seasons.map((season) => season.seriesId)).toEqual(['old', 'old']);
      });

      it.each([
        ['several shows share the title', [hit(95557), hit(1)], ['old']],
        ['several rows share the title', [hit(95557)], ['old', 'older']],
      ])('answers title_conflict when %s, writing nothing', async (_case, hits, rowIds) => {
        const { deps, tvAdd, tvRefresh } = withHits(hits, rowIds);

        await expect(createAddRequestService(deps).addSeries({ tmdbId: 95557 })).resolves.toEqual({
          status: 'title_conflict',
        });
        expect(tvRefresh.state.adopted).toEqual([]);
        expect(tvAdd.state.inserts).toEqual([]);
      });

      it('tracks a new series when the title belongs to another show', async () => {
        const { deps, tvAdd, tvRefresh } = withHits([hit(1)], ['old']);

        await expect(
          createAddRequestService(deps).addSeries({ tmdbId: 95557 }),
        ).resolves.toMatchObject({ status: 'tracked', created: true });
        expect(tvRefresh.state.adopted).toEqual([]);
        expect(tvAdd.state.inserts).toHaveLength(1);
      });
    });

    it('answers an existing row with created: false, without consulting the provider', async () => {
      const getSeries = vi.fn(async () => tvSeriesMeta());
      const { deps, tvAdd, tvRefresh } = fakeDeps({
        tvMetadataProvider: {
          searchSeries: async () => [],
          getSeries,
          getSeasonEpisodes: async () => [],
        },
      });
      tvAdd.state.rows.set(95557, { id: SERIES_ID, title: 'Severance' });

      const outcome = await createAddRequestService(deps).addSeries({ tmdbId: 95557 });

      // Idempotent re-add: no provider spend, no insert, no re-seed — the
      // refresh sweep updates the row from here on.
      expect(getSeries).not.toHaveBeenCalled();
      expect(tvAdd.state.inserts).toEqual([]);
      expect(tvRefresh.state.episodes).toEqual([]);
      expect(outcome).toMatchObject({ status: 'tracked', created: false });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.series.id).toBe(SERIES_ID);
    });

    it('falls through to insert when the tracked row vanishes before the detail read', async () => {
      const findByTmdbId = vi.fn(async (): Promise<{ id: string } | null> => ({ id: 'ghost' }));
      const insertTracked = vi.fn(async () => ({ id: 'series-9' }));
      const getSeriesDetail = vi
        .fn(async (): Promise<TvSeriesDetailRow | null> => seriesDetail())
        .mockResolvedValueOnce(null);
      const { deps } = fakeDeps({
        tvAddStore: { findByTmdbId, insertTracked, findUnmatchedByTitle: async () => [] },
        tvSeriesStore: { getSeriesDetail },
      });

      const outcome = await createAddRequestService(deps).addSeries({ tmdbId: 95557 });

      // The delete raced the lookup: the insert path proceeds and the add
      // still succeeds — no conflict re-find happens.
      expect(outcome).toMatchObject({ status: 'tracked', created: true });
      expect(insertTracked).toHaveBeenCalledOnce();
      expect(insertTracked).toHaveBeenCalledWith({
        ...{ tmdbId: 95557, title: 'Severance', monitored: true },
      });
      expect(findByTmdbId).toHaveBeenCalledOnce();
    });

    it('answers the winner\'s row when a concurrent add won the unique index', async () => {
      const findByTmdbId = vi
        .fn(async (): Promise<{ id: string } | null> => null)
        .mockResolvedValueOnce(null)
        .mockResolvedValue({ id: 'winner-series' });
      const insertTracked = vi.fn(async () => null);
      const getSeriesDetail = vi.fn(
        async (): Promise<TvSeriesDetailRow | null> => seriesDetail('winner-series'),
      );
      const { deps, tvRefresh } = fakeDeps({
        tvAddStore: { findByTmdbId, insertTracked, findUnmatchedByTitle: async () => [] },
        tvSeriesStore: { getSeriesDetail },
      });

      const outcome = await createAddRequestService(deps).addSeries({ tmdbId: 95557 });

      expect(outcome).toMatchObject({ status: 'tracked', created: false });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.series.id).toBe('winner-series');
      expect(insertTracked).toHaveBeenCalledOnce();
      expect(findByTmdbId).toHaveBeenCalledTimes(2);
      // The loser never seeds — the winner's add owns the seeding.
      expect(tvRefresh.state.seasons).toEqual([]);
    });

    it('logs the anomaly and keeps the add when the provider drops the series mid-seed', async () => {
      let seen = 0;
      const getSeries = vi.fn(async () => {
        seen += 1;
        return seen === 1 ? tvSeriesMeta() : null;
      });
      const { deps, tvAdd, tvRefresh, warn } = fakeDeps({
        tvMetadataProvider: {
          searchSeries: async () => [],
          getSeries,
          getSeasonEpisodes: async () => [],
        },
      });

      const outcome = await createAddRequestService(deps).addSeries({ tmdbId: 95557 });

      // The row stands and the sweep retries; the add itself succeeds.
      expect(outcome).toMatchObject({ status: 'tracked', created: true, episodesSeeded: false });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith({ tmdbId: 95557 }, expect.any(String));
      expect(tvAdd.state.inserts).toHaveLength(1);
      expect(tvRefresh.state.episodes).toEqual([]);
    });

    it('throws when the detail read returns no row after a successful insert', async () => {
      const getSeriesDetail = vi.fn(async (): Promise<TvSeriesDetailRow | null> => null);
      const { deps } = fakeDeps({ tvSeriesStore: { getSeriesDetail } });

      await expect(
        createAddRequestService(deps).addSeries({ tmdbId: 95557 }),
      ).rejects.toThrow('add_series: detail read returned no row after insert');
    });
  });

  describe('add_movie', () => {
    it('answers not_found when the provider does not know the id, without inserting', async () => {
      const { deps, movieAdd } = fakeDeps({
        movieMetadataProvider: {
          searchMovies: async () => [],
          getMovie: async () => null,
          findByImdbId: async () => null,
        },
      });

      await expect(createAddRequestService(deps).addMovie({ tmdbId: 999999 })).resolves.toEqual({
        status: 'not_found',
      });
      expect(movieAdd.state.inserts).toEqual([]);
    });

    it('tracks a new movie, creating its franchise collection and deriving the year', async () => {
      const getMovie = vi.fn(async () => ({
        ...movieMeta(),
        collection: { tmdbId: 1234, name: 'Inception Collection' },
      }));
      const { deps, movieAdd, movieRefresh } = fakeDeps({
        movieMetadataProvider: {
          searchMovies: async () => [],
          getMovie,
          findByImdbId: async () => null,
        },
      });

      const outcome = await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

      expect(outcome).toMatchObject({ status: 'tracked', created: true });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.id).toBe('movie-1');
      // The refresh sweep's resolution rule: find, else create.
      expect(movieRefresh.state.created).toEqual([
        { tmdbId: 1234, name: 'Inception Collection' },
      ]);
      // The fake provider reports no release dates, so the row carries
      // nulls — the columns start empty and the refresh fills them.
      expect(movieAdd.state.inserts).toEqual([
        {
          tmdbId: 27205,
          monitored: true,
          title: 'Inception',
          year: 2010,
          overview: 'A thief who steals secrets dreams them.',
          posterUrl: 'https://tmdb.example/inception.jpg',
          backdropPath: null,
          collectionId: 'collection-1',
          theatricalReleaseDate: null,
          digitalReleaseDate: null,
          physicalReleaseDate: null,
        },
      ]);
    });

    it('stores the configured country\'s release dates with the movie (#519)', async () => {
      // The dates ride the getMovie lookup (#519 review): an added movie
      // counts as released from its dates instead of waiting for the next
      // daily refresh — which is up to 24 hours away.
      const getMovie = vi.fn(async () => ({
        ...movieMeta(),
        theatricalReleaseDate: '2010-07-16',
        digitalReleaseDate: '2010-10-14',
        physicalReleaseDate: '2010-11-16',
      }));
      const { deps, movieAdd } = fakeDeps({
        movieMetadataProvider: {
          searchMovies: async () => [],
          getMovie,
          findByImdbId: async () => null,
        },
        movieSettings: { getSettings: async () => ({ releaseDateCountry: 'DE' }) },
      });

      await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

      expect(getMovie).toHaveBeenCalledWith(27205, { releaseDateCountry: 'DE' });
      expect(movieAdd.state.inserts[0]).toMatchObject({
        theatricalReleaseDate: '2010-07-16',
        digitalReleaseDate: '2010-10-14',
        physicalReleaseDate: '2010-11-16',
      });
    });

    it('links an existing franchise collection instead of creating one', async () => {
      const getMovie = vi.fn(async () => ({
        ...movieMeta(),
        collection: { tmdbId: 1234, name: 'Inception Collection' },
      }));
      const { deps, movieAdd, movieRefresh } = fakeDeps({
        movieMetadataProvider: {
          searchMovies: async () => [],
          getMovie,
          findByImdbId: async () => null,
        },
      });
      movieRefresh.state.collections.push({
        id: 'col-exist',
        tmdbId: 1234,
        name: 'Inception Collection',
      });

      await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

      expect(movieRefresh.state.created).toEqual([]);
      expect(movieAdd.state.inserts[0]?.collectionId).toBe('col-exist');
    });

    it('tracks a stand-alone movie with a null collection and a null year', async () => {
      const getMovie = vi.fn(async () => ({ ...movieMeta(), releaseDate: null }));
      const { deps, movieAdd, movieRefresh } = fakeDeps({
        movieMetadataProvider: {
          searchMovies: async () => [],
          getMovie,
          findByImdbId: async () => null,
        },
      });

      await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

      expect(movieRefresh.state.created).toEqual([]);
      expect(movieAdd.state.inserts[0]).toMatchObject({ collectionId: null, year: null });
    });

    describe('with an unmatched library row of the same title', () => {
      const libraryRow = (overrides: Partial<MovieRow> = {}) => ({
        id: 'old',
        tmdbId: null,
        title: 'Inception',
        year: 2010,
        mediaItemId: 'item-1',
        libraryFileId: null,
        quality: null,
        ...overrides,
      });

      it('gives the row the id and metadata instead of tracking the movie twice', async () => {
        const { deps, movieAdd, movieImport, movieRefresh } = fakeDeps();
        movieImport.state.rows = [libraryRow()];

        const outcome = await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

        expect(outcome).toMatchObject({
          status: 'tracked',
          created: false,
          detail: { id: 'old' },
        });
        expect(movieImport.state.rows[0]?.tmdbId).toBe(27205);
        expect(movieRefresh.state.updates).toEqual([
          {
            id: 'old',
            values: {
              overview: 'A thief who steals secrets dreams them.',
              posterUrl: 'https://tmdb.example/inception.jpg',
            },
          },
        ]);
        expect(movieAdd.state.inserts).toEqual([]);
      });

      it('stores the provider\'s release dates on the adopted row too (#519)', async () => {
        // The unmatched path writes the same dates the insert path does:
        // the adopted row counts as released from its dates immediately.
        const getMovie = vi.fn(async () => ({
          ...movieMeta(),
          theatricalReleaseDate: '2010-07-16',
          digitalReleaseDate: '2010-10-14',
          physicalReleaseDate: '2010-11-16',
        }));
        const { deps, movieAdd, movieImport, movieRefresh } = fakeDeps({
          movieMetadataProvider: {
          searchMovies: async () => [],
          getMovie,
          findByImdbId: async () => null,
        },
        });
        movieImport.state.rows = [libraryRow()];

        await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

        expect(movieImport.state.rows[0]?.tmdbId).toBe(27205);
        expect(movieRefresh.state.updates).toEqual([
          {
            id: 'old',
            values: {
              overview: 'A thief who steals secrets dreams them.',
              posterUrl: 'https://tmdb.example/inception.jpg',
              theatricalReleaseDate: '2010-07-16',
              digitalReleaseDate: '2010-10-14',
              physicalReleaseDate: '2010-11-16',
            },
          },
        ]);
        expect(movieAdd.state.inserts).toEqual([]);
      });

      it.each([
        ['the row has no year', [libraryRow({ year: null })]],
        ['two rows fit', [libraryRow(), libraryRow({ id: 'older' })]],
      ])('answers title_conflict when %s, writing nothing', async (_case, rows) => {
        const { deps, movieAdd, movieImport } = fakeDeps();
        movieImport.state.rows = rows;

        await expect(createAddRequestService(deps).addMovie({ tmdbId: 27205 })).resolves.toEqual({
          status: 'title_conflict',
        });
        expect(movieImport.state.rows.every((row) => row.tmdbId === null)).toBe(true);
        expect(movieAdd.state.inserts).toEqual([]);
      });

      it.each([
        ['from another year', libraryRow({ year: 1995 })],
        ['matched to another movie', libraryRow({ tmdbId: 1 })],
      ])('tracks a new movie beside one %s', async (_case, row) => {
        const { deps, movieAdd, movieImport } = fakeDeps();
        movieImport.state.rows = [row];

        await expect(
          createAddRequestService(deps).addMovie({ tmdbId: 27205 }),
        ).resolves.toMatchObject({ status: 'tracked', created: true });
        expect(movieAdd.state.inserts).toHaveLength(1);
      });
    });

    it('answers an existing row with created: false, without consulting the provider', async () => {
      const getMovie = vi.fn(async () => movieMeta());
      const { deps, movieAdd } = fakeDeps({
        movieMetadataProvider: {
          searchMovies: async () => [],
          getMovie,
          findByImdbId: async () => null,
        },
      });
      movieAdd.state.rows.set(27205, { id: MOVIE_ID });

      const outcome = await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

      expect(getMovie).not.toHaveBeenCalled();
      expect(movieAdd.state.inserts).toEqual([]);
      expect(outcome).toMatchObject({ status: 'tracked', created: false });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.id).toBe(MOVIE_ID);
    });

    it('answers the winner\'s row when a concurrent add won the unique index', async () => {
      const findByTmdbId = vi
        .fn(async (): Promise<{ id: string } | null> => null)
        .mockResolvedValueOnce(null)
        .mockResolvedValue({ id: 'winner-movie' });
      const insertTracked = vi.fn(async () => null);
      const { deps } = fakeDeps({ movieAddStore: { findByTmdbId, insertTracked } });

      const outcome = await createAddRequestService(deps).addMovie({ tmdbId: 27205 });

      expect(outcome).toMatchObject({ status: 'tracked', created: false });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.id).toBe('winner-movie');
      expect(insertTracked).toHaveBeenCalledOnce();
      expect(findByTmdbId).toHaveBeenCalledTimes(2);
    });

    it('throws when the detail read returns no row after a successful insert', async () => {
      const getMovie = vi.fn(async (): Promise<MovieDetailRow | null> => null);
      const { deps } = fakeDeps({ movieLibraryStore: { getMovie } });

      await expect(
        createAddRequestService(deps).addMovie({ tmdbId: 27205 }),
      ).rejects.toThrow('add_movie: detail read returned no row after insert');
    });
  });
});

describe('add-request service — music and books (issue #219)', () => {
  describe('add_artist', () => {
    const artistHit = (artistMbid: string, name = 'Radiohead') => ({
      artistMbid,
      name,
      disambiguation: null,
      score: 100,
    });
    const withSearch = (
      hits: ReturnType<typeof artistHit>[],
      unmatched: { id: string; name: string }[],
    ) => {
      const fakes = fakeDeps({
        musicMetadataProvider: musicProvider({ searchArtists: async () => hits }),
      });
      fakes.musicAdd.state.unmatched = unmatched;
      fakes.musicImport.state.rows = unmatched.map((row) => ({ ...row, artistMbid: null }));
      return fakes;
    };
    const add = (deps: AddRequestDeps, artistMbid = ARTIST_MBID) =>
      createAddRequestService(deps).addArtist({ artistMbid });

    it('answers not_found when the provider does not know the id, without inserting', async () => {
      const { deps, musicAdd } = fakeDeps({
        musicMetadataProvider: musicProvider({ getArtist: async () => null }),
      });

      await expect(add(deps)).resolves.toEqual({ status: 'not_found' });
      expect(musicAdd.state.inserts).toEqual([]);
      expect(musicAdd.state.albums).toEqual([]);
    });

    it('tracks a new artist and seeds its release groups as file-less albums', async () => {
      const { deps, musicAdd } = fakeDeps();

      await expect(add(deps)).resolves.toMatchObject({
        status: 'tracked',
        created: true,
        albumsSeeded: true,
        albumsAdded: 2,
        detail: { artist: { id: 'artist-1' } },
      });
      expect(musicAdd.state.inserts).toEqual([
        { artistMbid: ARTIST_MBID, name: 'Radiohead', sortName: null },
      ]);
      expect(musicAdd.state.albums).toEqual([
        {
          artistId: 'artist-1',
          title: 'Pablo Honey',
          releaseGroupId: 'rg-1',
          firstReleaseDate: null,
          firstReleasePrecision: null,
        },
        {
          artistId: 'artist-1',
          title: 'OK Computer',
          releaseGroupId: 'rg-2',
          firstReleaseDate: null,
          firstReleasePrecision: null,
        },
      ]);
    });

    it('answers a re-add with created: false and adds only what is missing', async () => {
      const { deps, musicAdd } = fakeDeps();
      musicAdd.state.rows.set(ARTIST_MBID, { id: 'artist-9', name: 'Radiohead' });

      await expect(add(deps)).resolves.toMatchObject({ created: false, albumsAdded: 2 });
      await expect(add(deps)).resolves.toMatchObject({ created: false, albumsAdded: 0 });
      expect(musicAdd.state.albums).toHaveLength(2);
      expect(musicAdd.state.inserts).toEqual([]);
    });

    it('never adds an album the library already holds, and gives it its id', async () => {
      const { deps, musicAdd, musicImport } = fakeDeps();
      musicAdd.state.rows.set(ARTIST_MBID, { id: 'artist-9', name: 'Radiohead' });
      musicAdd.state.owned = [
        { id: 'owned', artistId: 'artist-9', title: 'OK Computer', releaseGroupId: null, year: 1997 },
      ];

      await expect(add(deps)).resolves.toMatchObject({ albumsAdded: 1 });
      expect(musicAdd.state.albums.map((album) => album.title)).toEqual(['Pablo Honey']);
      expect(musicImport.state.albumIds).toEqual([{ albumId: 'owned', releaseGroupId: 'rg-2' }]);
    });

    it('finds the tracked artist for an uppercase MBID', async () => {
      const { deps, musicAdd } = fakeDeps();
      musicAdd.state.rows.set(ARTIST_MBID, { id: 'artist-9', name: 'Radiohead' });

      await expect(add(deps, ARTIST_MBID.toUpperCase())).resolves.toMatchObject({
        created: false,
        detail: { artist: { id: 'artist-9' } },
      });
      expect(musicAdd.state.inserts).toEqual([]);
    });

    it('stores a new artist under the lowercase MBID', async () => {
      const { deps, musicAdd } = fakeDeps();

      await add(deps, ARTIST_MBID.toUpperCase());
      expect(musicAdd.state.inserts[0]?.artistMbid).toBe(ARTIST_MBID);
    });

    it("follows a merged artist's old MBID to the tracked artist", async () => {
      const { deps, musicAdd } = fakeDeps();
      musicAdd.state.rows.set(ARTIST_MBID, { id: 'artist-9', name: 'Radiohead' });

      await expect(add(deps, '00000000-0000-4000-8000-00000000000a')).resolves.toMatchObject({
        created: false,
        detail: { artist: { id: 'artist-9' } },
      });
      expect(musicAdd.state.inserts).toEqual([]);
    });

    it.each([true, false])(
      'says so when the provider fails while seeding (artist tracked before: %s)',
      async (tracked) => {
        const { deps, musicAdd, warn } = fakeDeps({
          musicMetadataProvider: musicProvider({
            listReleaseGroups: async () => {
              throw new MusicMetadataError('rate_limited');
            },
          }),
        });
        if (tracked) {
          musicAdd.state.rows.set(ARTIST_MBID, { id: 'artist-9', name: 'Radiohead' });
        }

        // The row stands, so an error answer would tell the agent it does not.
        await expect(add(deps)).resolves.toMatchObject({
          status: 'tracked',
          created: !tracked,
          albumsSeeded: false,
          albumsAdded: 0,
        });
        expect(warn).toHaveBeenCalledWith(
          { artistMbid: ARTIST_MBID, reason: 'rate_limited' },
          expect.any(String),
        );
        expect(musicAdd.state.albums).toEqual([]);
      },
    );

    it('adds each album once when two calls for one artist overlap', async () => {
      const { deps, musicAdd } = fakeDeps();
      const insert = deps.musicAddStore.insertSeededAlbum;
      deps.musicAddStore.insertSeededAlbum = async (row) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        await insert(row);
      };
      const service = createAddRequestService(deps);

      const outcomes = await Promise.all([
        service.addArtist({ artistMbid: ARTIST_MBID }),
        service.addArtist({ artistMbid: ARTIST_MBID }),
      ]);

      expect(musicAdd.state.albums.map((album) => album.title)).toEqual([
        'Pablo Honey',
        'OK Computer',
      ]);
      expect(outcomes).toMatchObject([
        { created: true, albumsAdded: 2 },
        { created: false, albumsAdded: 0 },
      ]);
    });

    it('seeds again after a seeding that threw', async () => {
      const { deps, musicAdd } = fakeDeps();
      const insert = deps.musicAddStore.insertSeededAlbum;
      deps.musicAddStore.insertSeededAlbum = async () => {
        throw new Error('db down');
      };
      const service = createAddRequestService(deps);

      await expect(service.addArtist({ artistMbid: ARTIST_MBID })).rejects.toThrow('db down');
      deps.musicAddStore.insertSeededAlbum = insert;
      await expect(service.addArtist({ artistMbid: ARTIST_MBID })).resolves.toMatchObject({
        created: false,
        albumsAdded: 2,
      });
      expect(musicAdd.state.albums).toHaveLength(2);
    });

    describe('with an unmatched library row of the same name', () => {
      it('gives the row the MBID and seeds it instead of tracking the artist twice', async () => {
        const { deps, musicAdd, musicImport } = withSearch(
          [artistHit(ARTIST_MBID), artistHit('00000000-0000-4000-8000-000000000001', 'Radiohead (US)')],
          [{ id: 'old', name: 'Radiohead' }],
        );

        await expect(add(deps)).resolves.toMatchObject({
          status: 'tracked',
          created: false,
          detail: { artist: { id: 'old' } },
        });
        expect(musicImport.state.rows[0]?.artistMbid).toBe(ARTIST_MBID);
        expect(musicAdd.state.inserts).toEqual([]);
        expect(musicAdd.state.albums.map((album) => album.artistId)).toEqual(['old', 'old']);
      });

      it.each([
        [
          'several artists share the name',
          [artistHit(ARTIST_MBID), artistHit('00000000-0000-4000-8000-000000000002')],
          ['old'],
        ],
        ['several rows share the name', [artistHit(ARTIST_MBID)], ['old', 'older']],
      ])('answers title_conflict when %s, writing nothing', async (_case, hits, rowIds) => {
        const { deps, musicAdd, musicImport } = withSearch(
          hits,
          rowIds.map((id) => ({ id, name: 'Radiohead' })),
        );

        await expect(add(deps)).resolves.toEqual({ status: 'title_conflict' });
        expect(musicImport.state.rows.every((row) => row.artistMbid === null)).toBe(true);
        expect(musicAdd.state.inserts).toEqual([]);
        expect(musicAdd.state.albums).toEqual([]);
      });

      it('tracks a new artist when the name belongs to another artist', async () => {
        const { deps, musicAdd } = withSearch(
          [artistHit('00000000-0000-4000-8000-000000000003')],
          [{ id: 'old', name: 'Radiohead' }],
        );

        await expect(add(deps)).resolves.toMatchObject({ status: 'tracked', created: true });
        expect(musicAdd.state.inserts).toHaveLength(1);
      });
    });

    it("answers the winner's row when a concurrent add won the unique index", async () => {
      const { deps, musicAdd } = fakeDeps();
      deps.musicAddStore.findByMbid = vi
        .fn(async (): Promise<{ id: string } | null> => ({ id: 'winner-artist' }))
        .mockResolvedValueOnce(null);
      deps.musicAddStore.insertTracked = async () => null;

      await expect(add(deps)).resolves.toMatchObject({
        status: 'tracked',
        created: false,
        detail: { artist: { id: 'winner-artist' } },
      });
      // Whoever seeds first, the other finds nothing left to add.
      expect(musicAdd.state.albums).toHaveLength(2);
    });

    it('throws when the detail read returns no row after a successful insert', async () => {
      const { deps } = fakeDeps({ musicLibraryStore: { getArtistWithAlbums: async () => null } });

      await expect(add(deps)).rejects.toThrow(
        'add_artist: detail read returned no row after insert',
      );
    });
  });

  describe('set_artist_mbid (#714 review)', () => {
    const RIGHT = 'b1a9c0e9-d987-4042-ae91-78d6a3267d69';
    const WRONG = 'f705d323-0008-45e0-b631-f41f3e7189de';
    const setUp = (
      current: string | null,
      getArtist: () => Promise<{ artistMbid: string } | null> = async () => ({ artistMbid: RIGHT }),
    ) => {
      const fakes = fakeDeps({
        musicMetadataProvider: musicProvider({
          getArtist: vi.fn(getArtist) as unknown as MusicMetadataProvider['getArtist'],
        }),
      });
      const { rows } = fakes.musicImport.state;
      rows.push({ id: ARTIST_ID, name: 'Radiohead', artistMbid: current });
      const deps: AddRequestDeps = {
        ...fakes.deps,
        musicLibraryStore: {
          getArtistWithAlbums: async (id) => {
            const row = rows.find((artist) => artist.id === id);
            const detail = musicArtistDetail(id);
            return row === undefined
              ? null
              : { ...detail, artist: { ...detail.artist, artistMbid: row.artistMbid } };
          },
        },
      };
      const set = (artistMbid: string, replace?: boolean) =>
        createAddRequestService(deps).setArtistMbid({ artistId: ARTIST_ID, artistMbid, replace });
      return { rows, set, getArtist: deps.musicMetadataProvider.getArtist };
    };

    it('stores the id MusicBrainz answers: a merged artist has a new one', async () => {
      const { rows, set } = setUp(null);
      expect(await set(WRONG)).toEqual({ status: 'set', musicbrainzMbid: RIGHT });
      expect(rows[0]?.artistMbid).toBe(RIGHT);
    });

    it('stores nothing for an id MusicBrainz does not know, or when it cannot be asked', async () => {
      const unknown = setUp(null, async () => null);
      expect(await unknown.set(WRONG)).toEqual({ status: 'unknown_mbid', musicbrainzMbid: WRONG });
      expect(unknown.rows[0]?.artistMbid).toBeNull();

      const down = setUp(null, () => Promise.reject(new Error('down')));
      await expect(down.set(WRONG)).rejects.toThrow('down');
      expect(down.rows[0]?.artistMbid).toBeNull();
    });

    it('corrects a wrong id only when asked to', async () => {
      const { rows, set, getArtist } = setUp(WRONG);
      expect(await set(RIGHT)).toEqual({ status: 'already_set', musicbrainzMbid: WRONG });
      expect(getArtist).not.toHaveBeenCalled();
      expect(await set(RIGHT, true)).toEqual({ status: 'set', musicbrainzMbid: RIGHT });
      expect(rows[0]?.artistMbid).toBe(RIGHT);
    });

    it('never takes the id of another artist', async () => {
      const { rows, set } = setUp(WRONG);
      rows.push({ id: 'other', name: 'Other', artistMbid: RIGHT });
      expect(await set(RIGHT, true)).toEqual({ status: 'conflict', musicbrainzMbid: RIGHT });
      expect(rows[0]?.artistMbid).toBe(WRONG);
    });
  });

  describe('add_author', () => {
    it('answers not_found when the provider does not know the key, without inserting', async () => {
      const { deps, booksAdd } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor: async () => null,
          getWork: async () => bookWorkMeta(),
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });

      await expect(
        createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
      ).resolves.toEqual({ status: 'not_found' });
      expect(booksAdd.state.authorInserts).toEqual([]);
      expect(booksAdd.state.bookInserts).toEqual([]);
    });

    it('tracks a new author and seeds the first page of works as file-less books', async () => {
      const { deps, booksAdd } = fakeDeps();

      const outcome = await createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY });

      expect(outcome).toMatchObject({ status: 'tracked', created: true });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.author.id).toBe('author-1');
      expect(booksAdd.state.authorInserts).toEqual([
        { authorKey: AUTHOR_KEY, name: 'Ursula K. Le Guin' },
      ]);
      // The works go in with a null year — the work refs carry none.
      expect(booksAdd.state.bookInserts).toEqual([
        { authorId: 'author-1', title: 'A Wizard of Earthsea', workKey: 'OL9331W', year: null },
        {
          authorId: 'author-1',
          title: 'The Left Hand of Darkness',
          workKey: 'OL9332W',
          year: null,
        },
      ]);
    });

    it('answers a re-add with created: false and never duplicates a seeded work', async () => {
      const getAuthor = vi.fn(async () => bookAuthorMeta());
      const { deps, booksAdd } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor,
          getWork: async () => bookWorkMeta(),
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });
      booksAdd.state.authors.set(AUTHOR_KEY, { id: 'author-9', name: 'Ursula K. Le Guin' });

      await expect(
        createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
      ).resolves.toMatchObject({ status: 'tracked', created: false });
      expect(booksAdd.state.books.size).toBe(2);

      // A second re-add finds nothing left to add.
      await expect(
        createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
      ).resolves.toMatchObject({ status: 'tracked', created: false });
      expect(booksAdd.state.books.size).toBe(2);
      expect(booksAdd.state.authorInserts).toEqual([]);
      expect(getAuthor).toHaveBeenCalledTimes(2);
    });

    it('keeps the tracked author when the provider fails during a re-add seed', async () => {
      const { deps, booksAdd, warn } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor: async () => {
            throw new BooksMetadataError('timeout');
          },
          getWork: async () => bookWorkMeta(),
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });
      booksAdd.state.authors.set(AUTHOR_KEY, { id: 'author-9', name: 'Ursula K. Le Guin' });

      const outcome = await createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY });

      expect(outcome).toMatchObject({ status: 'tracked', created: false, booksSeeded: false });
      expect(warn).toHaveBeenCalledWith(
        { authorKey: AUTHOR_KEY, reason: 'timeout' },
        expect.any(String),
      );
      expect(booksAdd.state.bookInserts).toEqual([]);
    });

    it('answers the winner\'s row when a concurrent add won the unique index', async () => {
      const findAuthorByKey = vi
        .fn(async (): Promise<{ id: string } | null> => null)
        .mockResolvedValueOnce(null)
        .mockResolvedValue({ id: 'winner-author' });
      const createAuthorTracked = vi.fn(async () => null);
      const { deps } = fakeDeps();
      Object.assign(deps.booksAddStore, { findAuthorByKey, createAuthorTracked });

      const outcome = await createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY });

      expect(outcome).toMatchObject({ status: 'tracked', created: false });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.author.id).toBe('winner-author');
      expect(createAuthorTracked).toHaveBeenCalledOnce();
      expect(findAuthorByKey).toHaveBeenCalledTimes(2);
    });

    describe('with an imported author of the same name', () => {
      const imported = (titles: string[], ids = ['old']) => {
        const fakes = fakeDeps();
        fakes.booksAdd.state.unmatchedAuthors = ids.map((id) => ({
          id,
          name: 'Ursula K. Le Guin',
          authorKey: null,
        }));
        fakes.booksAdd.state.unmatchedBooks = titles.map((title, index) => ({
          id: `owned-${index}`,
          authorId: 'old',
          title,
          workKey: null,
          year: null,
        }));
        return fakes;
      };

      it('takes that author over and leaves the owned book alone', async () => {
        const { deps, booksAdd } = imported(['A Wizard of Earthsea']);

        await expect(
          createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
        ).resolves.toMatchObject({
          status: 'tracked',
          created: false,
          booksSeeded: true,
          booksAdded: 1,
          detail: { author: { id: 'old' } },
        });
        expect(booksAdd.state.authorInserts).toEqual([]);
        expect(booksAdd.state.bookInserts.map((book) => book.title)).toEqual([
          'The Left Hand of Darkness',
        ]);
      });

      it('recognizes the author by a book whose title carries a series note', async () => {
        const { deps } = imported(['A Wizard of Earthsea (Earthsea Cycle, 1)']);

        await expect(
          createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
        ).resolves.toMatchObject({ created: false, detail: { author: { id: 'old' } } });
      });

      it('takes over an author without any books', async () => {
        const { deps, booksAdd } = imported([]);

        await expect(
          createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
        ).resolves.toMatchObject({ created: false, booksAdded: 2 });
        expect(booksAdd.state.authorInserts).toEqual([]);
      });

      it.each([
        ['none of its books is known', ['Somebody Else Entirely'], ['old']],
        ['two authors share the name', ['A Wizard of Earthsea'], ['old', 'older']],
      ])('answers title_conflict when %s, writing nothing', async (_case, titles, ids) => {
        const { deps, booksAdd } = imported(titles, ids);

        await expect(
          createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
        ).resolves.toEqual({ status: 'title_conflict' });
        expect(booksAdd.state.unmatchedAuthors.every((row) => row.authorKey === null)).toBe(true);
        expect(booksAdd.state.authorInserts).toEqual([]);
        expect(booksAdd.state.bookInserts).toEqual([]);
      });
    });

    it('adds one book when OpenLibrary lists it as two works', async () => {
      const { deps, booksAdd } = fakeDeps();
      deps.booksMetadataProvider.getAuthor = async () => ({
        ...bookAuthorMeta(),
        works: [
          { workKey: 'OL1W', title: 'The Dispossessed', coverImageUrl: null },
          { workKey: 'OL2W', title: 'The dispossessed', coverImageUrl: null },
        ],
      });

      await expect(
        createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
      ).resolves.toMatchObject({ booksAdded: 1 });
      expect(booksAdd.state.bookInserts.map((book) => book.workKey)).toEqual(['OL1W']);
    });

    it('throws when the detail read returns no row after a successful insert', async () => {
      const getAuthorWithBooks = vi.fn(async () => null);
      const { deps } = fakeDeps({
        booksLibraryStore: { getAuthorWithBooks, getBookWithEditions: async () => null },
      });

      await expect(
        createAddRequestService(deps).addAuthor({ authorKey: AUTHOR_KEY }),
      ).rejects.toThrow('add_author: detail read returned no row after insert');
    });
  });

  describe('add_book', () => {
    const unmatchedRow = (
      overrides: Partial<TrackedBook & { authorId: string }> = {},
    ): TrackedBook & { authorId: string } => ({
      id: 'old',
      authorId: 'author-9',
      title: 'A Wizard of Earthsea',
      year: 1968,
      workKey: null,
      ...overrides,
    });
    /** The author exists; the unmatched rows are what the test drives. */
    const withAuthor = (rows: ReturnType<typeof unmatchedRow>[]) => {
      const fakes = fakeDeps();
      fakes.booksAdd.state.authors.set(AUTHOR_KEY, {
        id: 'author-9',
        name: 'Ursula K. Le Guin',
      });
      fakes.booksAdd.state.unmatchedBooks = rows;
      return fakes;
    };

    it('answers not_found when the provider does not know the key, without inserting', async () => {
      const { deps, booksAdd } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor: async () => bookAuthorMeta(),
          getWork: async () => null,
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });

      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).resolves.toEqual({ status: 'not_found' });
      expect(booksAdd.state.authorInserts).toEqual([]);
      expect(booksAdd.state.bookInserts).toEqual([]);
    });

    it.each([
      ['names no author', []],
      ['names several authors', [{ authorKey: AUTHOR_KEY }, { authorKey: 'OL111A' }]],
    ])('answers ambiguous_author when the work %s, writing nothing', async (_case, authors) => {
      const { deps, booksAdd } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor: async () => bookAuthorMeta(),
          getWork: async () => bookWorkMeta({ authors }),
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });

      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).resolves.toEqual({ status: 'ambiguous_author' });
      expect(booksAdd.state.authorInserts).toEqual([]);
      expect(booksAdd.state.bookInserts).toEqual([]);
    });

    it('tracks a new book, creating its author row through one getAuthor call', async () => {
      const getAuthor = vi.fn(async () => bookAuthorMeta());
      const { deps, booksAdd } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor,
          getWork: async () => bookWorkMeta(),
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });

      const outcome = await createAddRequestService(deps).addBook({ workKey: WORK_KEY });

      expect(outcome).toMatchObject({ status: 'tracked', created: true });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.book.id).toBe('book-1');
      // The movie flow's collection pattern: one getAuthor call, only when
      // the author row does not exist yet.
      expect(getAuthor).toHaveBeenCalledOnce();
      expect(getAuthor).toHaveBeenCalledWith(AUTHOR_KEY);
      expect(booksAdd.state.authorInserts).toEqual([
        { authorKey: AUTHOR_KEY, name: 'Ursula K. Le Guin' },
      ]);
      // The book goes in under the created author with the provider's year —
      // and no editions: attribution is the import engine's ISBN job.
      expect(booksAdd.state.bookInserts).toEqual([
        {
          ...{ authorId: 'author-1', title: 'A Wizard of Earthsea', workKey: WORK_KEY },
          ...{ year: 1968, monitored: true },
        },
      ]);
    });

    it('uses an existing author row without a second provider call', async () => {
      const getAuthor = vi.fn(async () => bookAuthorMeta());
      const { deps, booksAdd } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor,
          getWork: async () => bookWorkMeta(),
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });
      booksAdd.state.authors.set(AUTHOR_KEY, { id: 'author-9', name: 'Ursula K. Le Guin' });

      await createAddRequestService(deps).addBook({ workKey: WORK_KEY });

      expect(getAuthor).not.toHaveBeenCalled();
      expect(booksAdd.state.authorInserts).toEqual([]);
      expect(booksAdd.state.bookInserts[0]).toMatchObject({ authorId: 'author-9' });
    });

    it('answers not_found when the work references an author OpenLibrary does not resolve', async () => {
      const { deps, booksAdd, warn } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor: async () => null,
          getWork: async () => bookWorkMeta(),
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });

      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).resolves.toEqual({ status: 'not_found' });
      expect(warn).toHaveBeenCalledWith(
        { workKey: WORK_KEY, authorKey: AUTHOR_KEY },
        expect.any(String),
      );
      expect(booksAdd.state.bookInserts).toEqual([]);
    });

    it('answers an existing book with created: false, without consulting the provider', async () => {
      const getWork = vi.fn(async () => bookWorkMeta());
      const { deps, booksAdd } = fakeDeps({
        booksMetadataProvider: {
          searchBooks: async () => [],
          getAuthor: async () => bookAuthorMeta(),
          getWork,
          getEdition: async () => null,
          getEditionByIsbn: async () => null,
          getWorkEditions: async () => [],
        },
      });
      booksAdd.state.books.set(WORK_KEY, { id: 'book-9', authorId: 'author-9' });

      const outcome = await createAddRequestService(deps).addBook({ workKey: WORK_KEY });

      // Idempotent re-add: no provider spend, no insert — and no seed, since
      // editions are the import engine's job.
      expect(getWork).not.toHaveBeenCalled();
      expect(booksAdd.state.bookInserts).toEqual([]);
      expect(outcome).toMatchObject({ status: 'tracked', created: false });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.book.id).toBe('book-9');
    });

    it('tracks the book under the imported author who owns other books', async () => {
      const { deps, booksAdd } = fakeDeps();
      booksAdd.state.unmatchedAuthors = [
        { id: 'old', name: 'Ursula K. Le Guin', authorKey: null },
      ];
      booksAdd.state.unmatchedBooks = [
        unmatchedRow({ authorId: 'old', title: 'The Left Hand of Darkness' }),
      ];

      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).resolves.toMatchObject({ status: 'tracked', created: true });
      expect(booksAdd.state.authorInserts).toEqual([]);
      expect(booksAdd.state.bookInserts).toMatchObject([{ authorId: 'old' }]);
    });

    it('matches the owned book of an imported author instead of adding it again', async () => {
      const { deps, booksAdd } = fakeDeps();
      booksAdd.state.unmatchedAuthors = [
        { id: 'old', name: 'Ursula K. Le Guin', authorKey: null },
      ];
      booksAdd.state.unmatchedBooks = [unmatchedRow({ id: 'owned', authorId: 'old' })];

      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).resolves.toMatchObject({ created: false, detail: { book: { id: 'owned' } } });
      expect(booksAdd.state.authorInserts).toEqual([]);
      expect(booksAdd.state.bookInserts).toEqual([]);
    });

    it('says when auto-search will skip the book because of its author', async () => {
      const { deps, booksAdd } = fakeDeps();
      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).resolves.toMatchObject({ created: true, authorMonitored: true });

      booksAdd.state.unmonitoredAuthors.add(AUTHOR_ID);
      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).resolves.toMatchObject({ created: false, authorMonitored: false });
    });

    describe('with an unmatched library row of the same title', () => {
      it('gives the row the work key instead of tracking the book twice', async () => {
        const { deps, booksAdd } = withAuthor([unmatchedRow()]);

        const outcome = await createAddRequestService(deps).addBook({ workKey: WORK_KEY });

        expect(outcome).toMatchObject({ status: 'tracked', created: false });
        if (outcome.status !== 'tracked') {
          throw new Error('unreachable');
        }
        expect(outcome.detail.book.id).toBe('old');
        expect(booksAdd.state.unmatchedBooks[0]?.workKey).toBe(WORK_KEY);
        expect(booksAdd.state.bookInserts).toEqual([]);
      });

      it.each([
        ['the row has no year', [unmatchedRow({ year: null })]],
        ['two rows fit', [unmatchedRow(), unmatchedRow({ id: 'older' })]],
      ])('answers title_conflict when %s, writing nothing', async (_case, rows) => {
        const { deps, booksAdd } = withAuthor(rows);

        await expect(
          createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
        ).resolves.toEqual({ status: 'title_conflict' });
        expect(booksAdd.state.unmatchedBooks.every((row) => row.workKey === null)).toBe(true);
        expect(booksAdd.state.bookInserts).toEqual([]);
      });

      it.each([1968, null])(
        'answers title_conflict for a second work of a tracked book (year %s)',
        async (year) => {
          const { deps, booksAdd } = withAuthor([unmatchedRow({ workKey: 'OL999W', year })]);

          await expect(
            createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
          ).resolves.toEqual({ status: 'title_conflict' });
          expect(booksAdd.state.bookInserts).toEqual([]);
        },
      );

      it('answers the tracked book when another add took the key meanwhile', async () => {
        const { deps, booksAdd } = withAuthor([unmatchedRow()]);
        const findBook = deps.booksAddStore.findBookByWorkKey;
        deps.booksAddStore.findBookByWorkKey = vi.fn(findBook).mockResolvedValueOnce(null);
        booksAdd.state.books.set(WORK_KEY, { id: 'seeded', authorId: 'author-9' });

        await expect(
          createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
        ).resolves.toMatchObject({
          status: 'tracked',
          created: false,
          detail: { book: { id: 'seeded' } },
        });
      });

      it('answers title_conflict when its year may be that of the edition', async () => {
        const { deps, booksAdd } = withAuthor([unmatchedRow({ year: 2004 })]);

        await expect(
          createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
        ).resolves.toEqual({ status: 'title_conflict' });
        expect(booksAdd.state.bookInserts).toEqual([]);
      });

      it('tracks a new book beside another work of another year', async () => {
        const { deps, booksAdd } = withAuthor([unmatchedRow({ year: 2004, workKey: 'OL999W' })]);

        await expect(
          createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
        ).resolves.toMatchObject({ status: 'tracked', created: true });
        expect(booksAdd.state.bookInserts).toHaveLength(1);
      });
    });

    it('answers the winner\'s row when a concurrent add won the unique index', async () => {
      const findBookByWorkKey = vi
        .fn(async (): Promise<{ id: string } | null> => null)
        .mockResolvedValueOnce(null)
        .mockResolvedValue({ id: 'winner-book' });
      const createBookTracked = vi.fn(async () => null);
      const { deps } = fakeDeps();
      Object.assign(deps.booksAddStore, { findBookByWorkKey, createBookTracked });

      const outcome = await createAddRequestService(deps).addBook({ workKey: WORK_KEY });

      expect(outcome).toMatchObject({ status: 'tracked', created: false });
      if (outcome.status !== 'tracked') {
        throw new Error('unreachable');
      }
      expect(outcome.detail.book.id).toBe('winner-book');
      expect(createBookTracked).toHaveBeenCalledOnce();
      expect(findBookByWorkKey).toHaveBeenCalledTimes(2);
    });

    it('throws when the detail read returns no row after a successful insert', async () => {
      const getBookWithEditions = vi.fn(async () => null);
      const { deps } = fakeDeps({
        booksLibraryStore: { getBookWithEditions, getAuthorWithBooks: async () => null },
      });

      await expect(
        createAddRequestService(deps).addBook({ workKey: WORK_KEY }),
      ).rejects.toThrow('add_book: detail read returned no row after insert');
    });
  });
});