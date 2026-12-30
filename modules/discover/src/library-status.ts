import { and, eq, inArray, isNull, lt, ne, not, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { movieHasFile, movieReleased } from '@mediarr/module-movies';
import { tvEpisodeHasFile } from '@mediarr/module-tv';
import type { DiscoverLibraryStatus, DiscoverTitleType } from '@mediarr/shared';

type TrackedStatus = Exclude<DiscoverLibraryStatus, 'not_in_library' | 'requested'>;

export type LibraryStatus =
  | { libraryId: string; status: TrackedStatus }
  | { libraryId: null; status: 'requested' };

export interface LibraryStatusStore {
  /** The titles of these TMDB ids that are in the library or requested (#343), by TMDB id. */
  statuses(type: DiscoverTitleType, tmdbIds: number[], now: Date): Promise<Map<number, LibraryStatus>>;
}

/** The episodes of a series, without specials. */
export interface EpisodeCounts {
  withFile: number;
  /** Aired and without a file, monitored or not: someone who looks for it finds it missing. */
  airedWithoutFile: number;
  /** Not aired yet, by a known date. */
  toCome: number;
  /** Without a file or an air date: TMDB often lists these before a series starts. */
  undated: number;
}

/** `premiered` says whether the first air date of the series has passed; null without one. */
export function seriesStatus(
  counts: EpisodeCounts,
  premiered: boolean | null,
): TrackedStatus {
  if (counts.withFile > 0) {
    return counts.airedWithoutFile > 0 ? 'partly_available' : 'available';
  }
  if (counts.airedWithoutFile > 0) return 'missing';
  if (counts.toCome > 0) return 'not_released';
  // No episode has a date, so the series' own date decides, if there is one.
  return (premiered ?? counts.undated === 0) ? 'missing' : 'not_released';
}

export function createLibraryStatusStore(db: MediarrDb): LibraryStatusStore {
  const { movies, tvSeries, tvSeasons, tvEpisodes, mediaRequests } = schema;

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
        // Counts the id: a series without episodes still has one joined row.
        undated: sql<number>`(count(${tvEpisodes.id}) filter (where ${and(isNull(tvEpisodes.airDate), not(hasFile))}))::int`,
        firstAiredAt: tvSeries.firstAiredAt,
      })
      .from(tvSeries)
      .leftJoin(tvSeasons, and(eq(tvSeasons.seriesId, tvSeries.id), ne(tvSeasons.seasonNumber, 0)))
      .leftJoin(tvEpisodes, eq(tvEpisodes.seasonId, tvSeasons.id))
      .where(inArray(tvSeries.tmdbId, tmdbIds))
      .groupBy(tvSeries.id);
    return rows.map(({ tmdbId, libraryId, firstAiredAt, ...counts }) => ({
      tmdbId,
      libraryId,
      status: seriesStatus(counts, firstAiredAt && firstAiredAt < now),
    }));
  }

  async function requested(type: DiscoverTitleType, tmdbIds: number[]): Promise<number[]> {
    const rows = await db
      .select({ providerId: mediaRequests.providerId })
      .from(mediaRequests)
      .where(
        and(
          eq(mediaRequests.status, 'pending'),
          eq(mediaRequests.module, type === 'movie' ? 'movies' : 'tv'),
          inArray(mediaRequests.providerId, tmdbIds.map(String)),
        ),
      );
    return rows.map(({ providerId }) => Number(providerId));
  }

  return {
    async statuses(type, tmdbIds, now) {
      if (tmdbIds.length === 0) return new Map();
      const [pending, rows] = await Promise.all([
        requested(type, tmdbIds),
        (type === 'movie' ? movieStatuses : seriesStatuses)(tmdbIds, now),
      ]);
      const statuses = new Map<number, LibraryStatus>(
        pending.map((tmdbId) => [tmdbId, { libraryId: null, status: 'requested' }]),
      );
      // What the library has says more than a request that nobody decided yet.
      for (const { tmdbId, ...status } of rows) if (tmdbId !== null) statuses.set(tmdbId, status);
      return statuses;
    },
  };
}
