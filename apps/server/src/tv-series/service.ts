import { removeTitle } from '../management/remove.js';
import { ManagementError, monitoredToggle } from '../management/service.js';
import type { TvSeriesAdminStore } from './store.js';

export { ManagementError as TvSeriesError } from '../management/service.js';

export interface TvSeriesServiceDeps {
  store: TvSeriesAdminStore;
}

export interface TvSeriesTmdbIdResult {
  seriesId: string;
  tmdbId: number;
  /** Provider-created episodes purged by an explicit replacement (#131). */
  purged: number;
  /** Provider-created episodes kept because they gained a file (#131). */
  retained: number;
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
   *
   * With `replace` (issue #131) an already-matched series swaps to the new
   * id instead of answering 409 already_matched: file-less provider-created
   * episodes are purged and provider-managed series metadata is reset for
   * re-backfill. Without the flag the conflict behavior is unchanged.
   */
  identifySeriesTmdbId(
    seriesId: string,
    tmdbId: number,
    replace?: boolean,
  ): Promise<TvSeriesTmdbIdResult>;
  /**
   * Takes the series out of the library (#521). Refused with a static code
   * while it has a file or a running download.
   */
  removeSeries(seriesId: string): Promise<void>;
}

export function createTvSeriesService(deps: TvSeriesServiceDeps): TvSeriesService {
  return {
    setSeriesMonitored: monitoredToggle('seriesId', 'series_not_found', (id, monitored) =>
      deps.store.setMonitored(id, monitored),
    ),

    removeSeries: removeTitle('series_not_found', (id) => deps.store.remove(id)),

    async identifySeriesTmdbId(seriesId, tmdbId, replace = false) {
      const series = await deps.store.getSeries(seriesId);
      if (series === null) {
        throw new ManagementError(404, 'series_not_found');
      }
      if (series.tmdbId !== null) {
        // Re-identifying to the same provider id is a no-op; a different
        // one is a conflict the user must resolve deliberately — unless the
        // request carries explicit replacement intent (#131).
        if (series.tmdbId === tmdbId) {
          return { seriesId, tmdbId, purged: 0, retained: 0 };
        }
        if (!replace) {
          throw new ManagementError(409, 'already_matched');
        }
        const outcome = await deps.store.replaceTmdbId(seriesId, series.tmdbId, tmdbId);
        if (outcome.status === 'replaced') {
          return { seriesId, tmdbId, purged: outcome.purged, retained: outcome.retained };
        }
        if (outcome.status === 'conflict') {
          throw new ManagementError(409, 'tmdb_id_conflict');
        }
        // The guarded swap didn't fire: the series' match changed between
        // the read and the transaction. Re-read to classify — a concurrent
        // replacement to the same id already left the state right (its purge
        // counts went with that transaction).
        const fresh = await deps.store.getSeries(seriesId);
        if (fresh?.tmdbId === tmdbId) {
          return { seriesId, tmdbId, purged: 0, retained: 0 };
        }
        if (fresh?.tmdbId !== null) {
          throw new ManagementError(409, 'already_matched');
        }
        throw new ManagementError(409, 'tmdb_id_conflict');
      }
      if (await deps.store.adoptSeriesTmdbId(seriesId, tmdbId)) {
        return { seriesId, tmdbId, purged: 0, retained: 0 };
      }
      // The guarded write didn't fire: either another series holds this id
      // or a concurrent write landed between the check and the adoption.
      // Re-read to classify — a concurrent same-id adoption already left
      // the series in the requested state.
      const fresh = await deps.store.getSeries(seriesId);
      if (fresh?.tmdbId === tmdbId) {
        return { seriesId, tmdbId, purged: 0, retained: 0 };
      }
      if (fresh?.tmdbId !== null) {
        throw new ManagementError(409, 'already_matched');
      }
      throw new ManagementError(409, 'tmdb_id_conflict');
    },
  };
}
