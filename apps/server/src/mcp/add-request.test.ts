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
 */
import { describe, expect, it, vi } from 'vitest';
import type {
  MovieAddStore,
  MovieDetailRow,
  MovieMetadataValues,
  MovieRefreshStore,
  MovieRow,
  MovieTrackedInsert,
} from '@mediarr/module-movies';
import {
  TvMetadataError,
  type TvAddStore,
  type TvRefreshStore,
  type TvSeriesDetailRow,
  type TvTrackedSeriesInsert,
} from '@mediarr/module-tv';
import type { Logger } from '../lib/logger.js';
import { createAddRequestService, type AddRequestDeps } from './add-request.js';

// RFC-4122 v4-shaped ids, same convention as the other MCP tests.
const SERIES_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const MOVIE_ID = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
const CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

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
      status: 'Returning Series',
      network: null,
      firstAiredAt: null,
      path: null,
    },
    stats: { total: 0, aired: 0, withFile: 0 },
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
    year: 2010,
    monitored: true,
    path: null,
    qualityProfileId: null,
    mediaItemId: null,
    filePath: null,
    quality: null,
    createdAt: CREATED_AT,
    qualityProfileName: null,
    collectionName: null,
  };
}

/** The provider answers the add flow's two calls: the lookup and the seed. */
function tvSeriesMeta() {
  return {
    tmdbId: 95557,
    title: 'Severance',
    overview: 'Four colleagues memory-altered at a shadowy corporation.',
    posterUrl: 'https://tmdb.example/severance.jpg',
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
    releaseDate: '2010-07-16',
    runtimeMinutes: 148,
    genres: ['Science Fiction', 'Action'],
    collection: null,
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
    listMonitoredIdentifiedSeries: async () => [],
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
    async updateMovieMetadata(id, values) {
      state.updates.push({ id, values });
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
    },
    tvAddStore: tvAdd.store,
    tvRefreshStore: tvRefresh.store,
    movieAddStore: movieAdd.store,
    movieImportStore: movieImport.store,
    movieRefreshStore: movieRefresh.store,
    tvSeriesStore: { getSeriesDetail: async (id) => seriesDetail(id) },
    movieLibraryStore: { getMovie: async (id) => movieDetail(id) },
    logger: { warn, error: vi.fn(), info: vi.fn() } as unknown as Logger,
    ...overrides,
  };
  return { deps, tvAdd, movieAdd, movieImport, tvRefresh, movieRefresh, warn };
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
      expect(tvAdd.state.inserts).toEqual([{ tmdbId: 95557, title: 'Severance' }]);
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
      expect(insertTracked).toHaveBeenCalledWith({ tmdbId: 95557, title: 'Severance' });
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
        movieMetadataProvider: { searchMovies: async () => [], getMovie: async () => null },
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
        movieMetadataProvider: { searchMovies: async () => [], getMovie },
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
      expect(movieAdd.state.inserts).toEqual([
        {
          tmdbId: 27205,
          title: 'Inception',
          year: 2010,
          overview: 'A thief who steals secrets dreams them.',
          posterUrl: 'https://tmdb.example/inception.jpg',
          collectionId: 'collection-1',
        },
      ]);
    });

    it('links an existing franchise collection instead of creating one', async () => {
      const getMovie = vi.fn(async () => ({
        ...movieMeta(),
        collection: { tmdbId: 1234, name: 'Inception Collection' },
      }));
      const { deps, movieAdd, movieRefresh } = fakeDeps({
        movieMetadataProvider: { searchMovies: async () => [], getMovie },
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
        movieMetadataProvider: { searchMovies: async () => [], getMovie },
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
        movieMetadataProvider: { searchMovies: async () => [], getMovie },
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