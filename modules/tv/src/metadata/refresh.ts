import type { TvMetadataProvider } from './types.js';
import { TvMetadataError } from './types.js';
import type { TvRefreshStore } from './refresh-store.js';

/**
 * Future-episode metadata refresh (issue #103): fills air dates (and titles/
 * stills) for tracked episodes from the metadata provider, so the calendar
 * (#102) can show upcoming episodes and episodes that air without a file
 * become "missing" the moment they pass.
 *
 * Scope: monitored series with a provider id only — unmonitored or unmatched
 * series never burn provider quota. Provider values are write-through but
 * never destructive: a null from the provider leaves an existing value
 * alone. Episodes whose local row is a multi-episode range ("5-6") are
 * skipped rather than double-tracked as individual numbers; the import
 * engine owns range rows.
 */

export interface TvMetadataRefreshSummary {
  seriesRefreshed: number;
  /** Provider said the series is gone, or the provider failed for it. */
  seriesFailed: number;
  seasonsCreated: number;
  /** Episodes the provider knows about that we had no row for. */
  episodesCreated: number;
  /** Existing rows refreshed with non-null provider values. */
  episodesUpdated: number;
  /** Provider episodes whose local row is a range that covers them. */
  episodesSkipped: number;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const RANGE = /^(\d+)-(\d+)$/;

/**
 * Provider air dates are YYYY-MM-DD strings (or null). Invalid dates are
 * treated as unknown — a calendar entry with a broken date is worse than
 * none.
 */
export function toAirDate(value: string | null): Date | null {
  if (value === null || !DATE_ONLY.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  // Round-trip rejects calendar-invalid dates like 2026-02-30.
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return parsed;
}

function coveredByRange(episodeNumbers: Iterable<string>, target: string): boolean {
  for (const existing of episodeNumbers) {
    const match = RANGE.exec(existing);
    if (match && Number(match[1]) <= Number(target) && Number(target) <= Number(match[2])) {
      return true;
    }
  }
  return false;
}

export async function runTvMetadataRefresh(
  store: TvRefreshStore,
  provider: TvMetadataProvider,
): Promise<TvMetadataRefreshSummary> {
  const summary: TvMetadataRefreshSummary = {
    seriesRefreshed: 0,
    seriesFailed: 0,
    seasonsCreated: 0,
    episodesCreated: 0,
    episodesUpdated: 0,
    episodesSkipped: 0,
  };

  const series = await store.listMonitoredIdentifiedSeries();
  for (const tracked of series) {
    try {
      const meta = await provider.getSeries(tracked.tmdbId);
      if (meta === null) {
        summary.seriesFailed += 1;
        continue;
      }
      for (const seasonRef of meta.seasons) {
        let season = await store.findSeason(tracked.id, seasonRef.seasonNumber);
        if (season === null) {
          season = await store.createSeason(tracked.id, seasonRef.seasonNumber);
          summary.seasonsCreated += 1;
        }
        const episodes = await provider.getSeasonEpisodes(tracked.tmdbId, seasonRef.seasonNumber);
        const local = await store.listEpisodes(season.id);
        const localByNumber = new Map(local.map((row) => [row.episodeNumber, row]));
        // Array, not a live iterator: coveredByRange runs per episode and a
        // Map keys iterator would be exhausted after the first check.
        const allNumbers = [...localByNumber.keys()];

        for (const episode of episodes) {
          const episodeNumber = String(episode.episodeNumber);
          const airDate = toAirDate(episode.airDate);
          const existing = localByNumber.get(episodeNumber);
          if (existing !== undefined) {
            // Write-through, never destructive: only non-null provider
            // values touch the row.
            const values: { title?: string; airDate?: Date; stillUrl?: string } = {};
            if (episode.title !== null) values.title = episode.title;
            if (airDate !== null) values.airDate = airDate;
            if (episode.stillUrl !== null) values.stillUrl = episode.stillUrl;
            if (Object.keys(values).length > 0) {
              await store.updateEpisodeMetadata(existing.id, values);
              summary.episodesUpdated += 1;
            }
            continue;
          }
          if (coveredByRange(allNumbers, episodeNumber)) {
            summary.episodesSkipped += 1;
            continue;
          }
          await store.insertEpisode({
            seasonId: season.id,
            episodeNumber,
            title: episode.title,
            airDate,
            stillUrl: episode.stillUrl,
          });
          summary.episodesCreated += 1;
        }
      }
      summary.seriesRefreshed += 1;
    } catch (error) {
      // One series' provider failure never aborts the sweep — same isolation
      // pattern as the library-sync and health jobs. Anything that isn't a
      // provider failure is a bug and fails the job loudly.
      if (error instanceof TvMetadataError) {
        summary.seriesFailed += 1;
        continue;
      }
      throw error;
    }
  }

  return summary;
}