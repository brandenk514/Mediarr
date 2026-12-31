import {
  runMovieMetadataRefresh,
  type MovieMetadataProvider,
  type MovieMetadataRefreshSummary,
  type MovieRefreshStore,
} from '@mediarr/module-movies';
import type { MovieSettingsStore } from '../movie-settings/store.js';

/** How often the background sweep refreshes movie metadata (#586). */
export const MOVIE_METADATA_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type MovieMetadataRefreshRunResult =
  | { status: 'refreshed'; summary: MovieMetadataRefreshSummary }
  | { status: 'provider_not_configured' };

/**
 * Runs one movie.metadata-refresh job (issue #36). Without a TMDB API key
 * the job is a logged no-op rather than a failure — the same posture as
 * the TV refresh job (#103).
 *
 * The daily scheduler (#586 review) exists so existing movies get their
 * wide backdrops without anyone pressing the manual trigger after an
 * upgrade: a new scheduler runs its first job right away on boot, which
 * is exactly the one post-upgrade refresh #586 asks for, and the cadence
 * then keeps the backdrop column filled for everything added later —
 * including the release dates (#519), so existing movies get theirs with
 * no manual step either.
 *
 * The release-date country is read per run (#519): a settings change
 * applies to the next refresh without a restart, and a corrupted stored
 * value fails the job loudly like any other non-provider error.
 */
export async function runMovieMetadataRefreshJob(
  store: MovieRefreshStore,
  provider: MovieMetadataProvider | null,
  settings: MovieSettingsStore,
  /** `withoutDetails`: only the movies that a scan has just found. */
  data?: { withoutDetails?: boolean },
  /**
   * Starts such a run again later. The daily run comes back by itself, but this
   * one was the only one to ask about the movies that got no answer.
   */
  retryLater?: () => Promise<unknown>,
): Promise<MovieMetadataRefreshRunResult> {
  if (provider === null) {
    return { status: 'provider_not_configured' };
  }
  const { releaseDateCountry } = await settings.getSettings();
  const withoutDetails = data?.withoutDetails === true;
  const summary = await runMovieMetadataRefresh(store, provider, {
    releaseDateCountry,
    withoutDetails,
  });
  if (withoutDetails && summary.unansweredReason !== undefined) await retryLater?.();
  return { status: 'refreshed', summary };
}