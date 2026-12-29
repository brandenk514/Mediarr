import { removeTitle } from '../management/remove.js';
import { ManagementError, monitoredToggle } from '../management/service.js';
import {
  MovieMetadataError,
  reportedReleaseDates,
  toReleaseYear,
  type MovieMetadataProvider,
} from '@mediarr/module-movies';
import type { MovieSettingsStore } from '../movie-settings/store.js';
import type { MovieAdminStore, MovieMatchMetadata } from './store.js';

export { ManagementError as MovieManagementError } from '../management/service.js';

export interface MovieManagementServiceDeps {
  store: MovieAdminStore;
  /** Null without a TMDB API key. */
  metadataProvider: MovieMetadataProvider | null;
  /** The release-date country a re-match asks the provider for (#519). */
  settings: Pick<MovieSettingsStore, 'getSettings'>;
}

export interface MovieManagementService {
  setMovieMonitored(
    movieId: string,
    monitored: boolean,
  ): Promise<{ movieId: string; monitored: boolean }>;
  /**
   * Manual identify (issue #38): adopt (or replace) a provider id for a
   * movie. Movies are flat — no provider-created children to purge — so a
   * matched movie re-identifies directly instead of answering the TV
   * flow's already_matched gate (#123/#131). Replacing a match looks up
   * the new movie first and stores its year and release dates with the id
   * (#519); when the lookup fails, nothing changes. The rest of the
   * metadata arrives on the next refresh — no automatic job fires here.
   */
  identifyMovieTmdbId(movieId: string, tmdbId: number): Promise<{ movieId: string; tmdbId: number }>;
  /**
   * Takes the movie out of the library (#521). Refused with a static code
   * while it has a file or a running download.
   */
  removeMovie(movieId: string): Promise<void>;
}

export function createMovieManagementService(
  deps: MovieManagementServiceDeps,
): MovieManagementService {
  /**
   * The year and release dates a replaced match needs right away: a row
   * without either counts as released, so an unreleased movie would be
   * auto-searched until the next refresh (#519).
   */
  async function matchMetadata(tmdbId: number): Promise<MovieMatchMetadata | null> {
    if (deps.metadataProvider === null) {
      return null;
    }
    const { releaseDateCountry } = await deps.settings.getSettings();
    let meta;
    try {
      meta = await deps.metadataProvider.getMovie(tmdbId, { releaseDateCountry });
    } catch (error) {
      if (!(error instanceof MovieMetadataError)) throw error;
      if (error.reason !== 'not_found') {
        throw new ManagementError(502, 'metadata_unavailable');
      }
      meta = null;
    }
    if (meta === null) {
      throw new ManagementError(404, 'tmdb_id_not_found');
    }
    return { year: toReleaseYear(meta.releaseDate), releaseDates: reportedReleaseDates(meta) };
  }

  return {
    setMovieMonitored: monitoredToggle('movieId', 'movie_not_found', (id, monitored) =>
      deps.store.setMonitored(id, monitored),
    ),

    removeMovie: removeTitle('movie_not_found', (id) => deps.store.remove(id)),

    async identifyMovieTmdbId(movieId, tmdbId) {
      const movie = await deps.store.getMovie(movieId);
      if (movie === null) {
        throw new ManagementError(404, 'movie_not_found');
      }
      if (movie.tmdbId === tmdbId) {
        // Re-identifying to the same provider id is a no-op success.
        return { movieId, tmdbId };
      }
      const match = movie.tmdbId === null ? null : await matchMetadata(tmdbId);
      const outcome = await deps.store.setTmdbId(movieId, tmdbId, movie.tmdbId, match);
      if (outcome.status === 'set') {
        return { movieId, tmdbId };
      }
      if (outcome.status === 'conflict') {
        throw new ManagementError(409, 'tmdb_id_conflict');
      }
      // The guarded write didn't fire: the movie's match changed between
      // the read and the transaction. Re-read to classify — a concurrent
      // write to the same id already left the state right.
      const fresh = await deps.store.getMovie(movieId);
      if (fresh === null) {
        throw new ManagementError(404, 'movie_not_found');
      }
      if (fresh.tmdbId === tmdbId) {
        return { movieId, tmdbId };
      }
      // Matched to a different id now: the client should retry the
      // identify — movies allow re-identification, nothing needs a
      // replacement decision first.
      throw new ManagementError(409, 'match_changed');
    },
  };
}
