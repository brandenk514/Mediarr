import type { TvSeriesAdminStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class TvSeriesError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'TvSeriesError';
  }
}

export interface TvSeriesServiceDeps {
  store: TvSeriesAdminStore;
}

export interface TvSeriesService {
  setSeriesMonitored(
    seriesId: string,
    monitored: boolean,
  ): Promise<{ seriesId: string; monitored: boolean }>;
  /**
   * Manual identify (issue #123): adopt a provider id for a title-only
   * series. A newly identified series' episode/air-date data arrives on the
   * next metadata refresh — no automatic job fires here.
   */
  identifySeriesTmdbId(
    seriesId: string,
    tmdbId: number,
  ): Promise<{ seriesId: string; tmdbId: number }>;
}

export function createTvSeriesService(deps: TvSeriesServiceDeps): TvSeriesService {
  return {
    async setSeriesMonitored(seriesId, monitored) {
      if (!(await deps.store.setMonitored(seriesId, monitored))) {
        throw new TvSeriesError(404, 'series_not_found');
      }
      return { seriesId, monitored };
    },

    async identifySeriesTmdbId(seriesId, tmdbId) {
      const series = await deps.store.getSeries(seriesId);
      if (series === null) {
        throw new TvSeriesError(404, 'series_not_found');
      }
      if (series.tmdbId !== null) {
        // Re-identifying to the same provider id is a no-op; a different
        // one is a conflict the user must resolve deliberately.
        if (series.tmdbId === tmdbId) {
          return { seriesId, tmdbId };
        }
        throw new TvSeriesError(409, 'already_matched');
      }
      if (await deps.store.adoptSeriesTmdbId(seriesId, tmdbId)) {
        return { seriesId, tmdbId };
      }
      // The guarded write didn't fire: either another series holds this id
      // or a concurrent write landed between the check and the adoption.
      // Re-read to classify — a concurrent same-id adoption already left
      // the series in the requested state.
      const fresh = await deps.store.getSeries(seriesId);
      if (fresh?.tmdbId === tmdbId) {
        return { seriesId, tmdbId };
      }
      if (fresh?.tmdbId !== null) {
        throw new TvSeriesError(409, 'already_matched');
      }
      throw new TvSeriesError(409, 'tmdb_id_conflict');
    },
  };
}