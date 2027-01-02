import { QUALITY, type TvQuality } from '@mediarr/shared';
import {
  improvesOn,
  isUpgrade,
  parseMovieFileQualityOrNull,
  parseMovieQuality,
  parseMovieTitle,
  parseMovieYear,
  profileRank,
  qualityRank,
} from '@mediarr/module-movies';
import { titlesMatch } from '../grabs/release-selection.js';
import type { DownloadGrabStore } from '../grabs/store.js';
import type { Logger } from '../lib/logger.js';
import {
  runWantedSweep,
  type WantedSearchSummary,
  type WantedSweep,
  type WantedSweepDeps,
} from '../wanted-search/sweep.js';
import type { MovieWantedRow, MovieWantedStore } from './store.js';

export {
  FAILED_GRAB_COOLDOWN_MS as MOVIE_FAILED_GRAB_COOLDOWN_MS,
  WANTED_SEARCH_BUDGET as MOVIE_WANTED_SEARCH_BUDGET,
  WANTED_SEARCH_COOLDOWN_MS as MOVIE_WANTED_SEARCH_COOLDOWN_MS,
  WANTED_SEARCH_INTERVAL_MS as MOVIE_WANTED_SEARCH_INTERVAL_MS,
} from '../wanted-search/sweep.js';

export interface MovieWantedSearchDeps extends WantedSweepDeps {
  wantedStore: MovieWantedStore;
  grabStore: Pick<
    DownloadGrabStore,
    'grabsByGuids' | 'inFlightMovieIds' | 'recentlyImportedIds'
  >;
}

/** Wanted-movie auto-search (#145), with the movies module's own parsers (#144). */
export function movieWantedSweep({
  wantedStore,
  grabStore,
  grabService,
}: Pick<MovieWantedSearchDeps, 'wantedStore' | 'grabStore' | 'grabService'>): WantedSweep<
  MovieWantedRow,
  TvQuality
> {
  return {
    module: 'movies',
    label: 'Movie',
    item: 'a movie',
    inFlightIds: () => grabStore.inFlightMovieIds(),
    listWanted: (now, cooldownBefore, limit, excludeIds) =>
      wantedStore.listWanted(now, cooldownBefore, limit, excludeIds),
    id: (movie) => movie.movieId,
    profileId: (movie) => movie.qualityProfileId,
    logIds: ({ movieId }) => ({ movieId }),
    // The query shape the movie release-search uses (#38).
    query: (movie) =>
      movie.year === null ? movie.title : `${movie.title} (${movie.year})`,
    matches: (title, movie) => {
      if (!titlesMatch(parseMovieTitle(title), movie.title)) {
        return false;
      }
      // The year rule: a release that parses a year must carry the
      // movie's year — remakes (Ocean's Eleven 1960/2001, King Kong
      // 1933/2005) never collide. Year-less scene releases match on title
      // alone: requiring a year token would make most real releases
      // ungrabable (the documented remake trade-off).
      const year = parseMovieYear(title);
      return year === null || movie.year === null || year === movie.year;
    },
    quality: QUALITY,
    rank: (title, qualities) => profileRank(parseMovieQuality(title), qualities),
    grab: async (release, { movieId }) => {
      await grabService.grab({ ...release, movieId });
    },
    byHand: {
      getTarget: (id) => wantedStore.getTarget(id),
      isUpgrade: (stored, qualities, allowed) =>
        isUpgrade(parseMovieFileQualityOrNull(stored), qualities, allowed),
      improvesOn: (title, stored, qualities) => {
        const candidate = parseMovieQuality(title);
        const current = parseMovieFileQualityOrNull(stored);
        return candidate !== null && current !== null && improvesOn(candidate, current, qualities);
      },
      fileRank: (stored) => {
        const quality = parseMovieFileQualityOrNull(stored);
        return quality && qualityRank(quality);
      },
      releaseRank: (title) => {
        const quality = parseMovieQuality(title);
        return quality && qualityRank(quality);
      },
    },
  };
}

export function runMovieWantedSearch(
  deps: MovieWantedSearchDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<WantedSearchSummary> {
  return runWantedSweep(movieWantedSweep(deps), deps, logger);
}
