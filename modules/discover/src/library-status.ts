import { and, eq, inArray, lt, ne, not, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { movieHasFile, movieReleased } from '@mediarr/module-movies';
import { tvEpisodeHasFile } from '@mediarr/module-tv';
import type { DiscoverLibraryStatus, DiscoverTitleType } from '@mediarr/shared';

export interface LibraryStatus {
  libraryId: string;
  status: Exclude<DiscoverLibraryStatus, 'not_in_library'>;
}

export interface LibraryStatusStore {
  /** The titles of these TMDB ids that are in the library, by TMDB id. */
  statuses(type: DiscoverTitleType, tmdbIds: number[], now: Date): Promise<Map<number, LibraryStatus>>;
}

/** The episodes of a series, without specials. */
export interface EpisodeCounts {
  withFile: number;
  /** Aired and without a file, monitored or not: someone who looks for it finds it missing. */
  airedWithoutFile: number;
  /** Not aired yet, by a known date. */
  toCome: number;
}

export function seriesStatus(counts: EpisodeCounts): LibraryStatus['status'] {
  if (counts.withFile > 0) {
    return counts.airedWithoutFile > 0 ? 'partly_available' : 'available';
  }
  return counts.airedWithoutFile === 0 && counts.toCome > 0 ? 'not_released' : 'missing';
}

export function createLibraryStatusStore(db: MediarrDb): LibraryStatusStore {
  const { movies, tvSeries, tvSeasons, tvEpisodes } = schema;

  async function movieStatuses(tmdbIds: number[], now: Date) {
    const rows = await db
      .select({
        tmdbId: movies.tmdbId,
        libraryId: movies.id,
        hasFile: sql<boolean>`${movieHasFile()}`,
        released: sql<boolean>`${movieReleased(now)}`,
      })
      .from(movies)
      .where(inArray(movies.tmdbId, tmdbIds));
    return rows.map(({ hasFile, released, ...row }) => ({
      ...row,
      status: hasFile ? ('available' as const) : released ? ('missing' as const) : ('not_released' as const),
    }));
  }

  async function seriesStatuses(tmdbIds: number[], now: Date) {
    const hasFile = tvEpisodeHasFile();
    const aired = lt(tvEpisodes.airDate, now);
    const rows = await db
      .select({
        tmdbId: tvSeries.tmdbId,
        libraryId: tvSeries.id,
        withFile: sql<number>`(count(*) filter (where ${hasFile}))::int`,
        airedWithoutFile: sql<number>`(count(*) filter (where ${and(aired, not(hasFile))}))::int`,
        toCome: sql<number>`(count(*) filter (where ${not(aired)}))::int`,
      })
      .from(tvSeries)
      .leftJoin(tvSeasons, and(eq(tvSeasons.seriesId, tvSeries.id), ne(tvSeasons.seasonNumber, 0)))
      .leftJoin(tvEpisodes, eq(tvEpisodes.seasonId, tvSeasons.id))
      .where(inArray(tvSeries.tmdbId, tmdbIds))
      .groupBy(tvSeries.id);
    return rows.map(({ tmdbId, libraryId, ...counts }) => ({
      tmdbId,
      libraryId,
      status: seriesStatus(counts),
    }));
  }

  return {
    async statuses(type, tmdbIds, now) {
      if (tmdbIds.length === 0) return new Map();
      const rows = await (type === 'movie' ? movieStatuses : seriesStatuses)(tmdbIds, now);
      return new Map(
        rows.flatMap(({ tmdbId, ...status }) => (tmdbId === null ? [] : [[tmdbId, status]])),
      );
    },
  };
}
