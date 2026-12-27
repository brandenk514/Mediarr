import {
  runMovieMetadataRefresh,
  type MovieMetadataProvider,
  type MovieMetadataRefreshSummary,
  type MovieRefreshStore,
} from '@mediarr/module-movies';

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
 * then keeps the backdrop column filled for everything added later.
 */
export async function runMovieMetadataRefreshJob(
  store: MovieRefreshStore,
  provider: MovieMetadataProvider | null,
): Promise<MovieMetadataRefreshRunResult> {
  if (provider === null) {
    return { status: 'provider_not_configured' };
  }
  return { status: 'refreshed', summary: await runMovieMetadataRefresh(store, provider) };
}