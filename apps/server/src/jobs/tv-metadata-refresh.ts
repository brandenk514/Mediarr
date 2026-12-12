import {
  runTvMetadataRefresh,
  type TvMetadataProvider,
  type TvMetadataRefreshSummary,
  type TvRefreshStore,
} from '@mediarr/module-tv';

/** How often the background sweep refreshes future-episode metadata. */
export const TV_METADATA_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type TvMetadataRefreshRunResult =
  | { status: 'refreshed'; summary: TvMetadataRefreshSummary }
  | { status: 'provider_not_configured' };

/**
 * Runs one tv.metadata-refresh job (issue #103). Without a TMDB API key the
 * job is a logged no-op rather than a failure — a Mediarr instance that
 * never configured the provider shouldn't accumulate failed jobs.
 */
export async function runTvMetadataRefreshJob(
  store: TvRefreshStore,
  provider: TvMetadataProvider | null,
): Promise<TvMetadataRefreshRunResult> {
  if (provider === null) {
    return { status: 'provider_not_configured' };
  }
  return { status: 'refreshed', summary: await runTvMetadataRefresh(store, provider) };
}