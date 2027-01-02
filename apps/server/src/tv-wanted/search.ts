import { QUALITY, type TvQuality } from '@mediarr/shared';
import {
  improvesOn,
  isUpgrade,
  parseEpisodePath,
  parseEpisodeQuality,
  parseQuality,
  parseSeriesTitle,
  profileRank,
  qualityRank,
} from '@mediarr/module-tv';
import { titlesMatch } from '../grabs/release-selection.js';
import type { DownloadGrabStore } from '../grabs/store.js';
import type { Logger } from '../lib/logger.js';
import {
  runWantedSweep,
  type WantedSearchSummary,
  type WantedSweep,
  type WantedSweepDeps,
} from '../wanted-search/sweep.js';
import type { TvWantedEpisodeRow, TvWantedStore } from './store.js';

export {
  FAILED_GRAB_COOLDOWN_MS as TV_FAILED_GRAB_COOLDOWN_MS,
  WANTED_SEARCH_BUDGET as TV_WANTED_SEARCH_BUDGET,
  WANTED_SEARCH_INTERVAL_MS as TV_WANTED_SEARCH_INTERVAL_MS,
} from '../wanted-search/sweep.js';

export interface TvWantedSearchDeps extends WantedSweepDeps {
  wantedStore: TvWantedStore;
  grabStore: Pick<
    DownloadGrabStore,
    'grabsByGuids' | 'inFlightEpisodeIds' | 'recentlyImportedIds'
  >;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Wanted-episode auto-search (#29). The parsers are the import engine's own
 * (#87/#98): a release must parse to this series and episode. A grab records
 * the episodes it covers as its in-flight scope, because a pack fills more
 * than the one searched for.
 */
export function tvWantedSweep({
  wantedStore,
  grabStore,
  grabService,
}: Pick<TvWantedSearchDeps, 'wantedStore' | 'grabStore' | 'grabService'>): WantedSweep<
  TvWantedEpisodeRow,
  TvQuality
> {
  return {
    module: 'tv',
    label: 'TV',
    item: 'an episode',
    inFlightIds: () => grabStore.inFlightEpisodeIds(),
    listWanted: (now, cooldownBefore, limit, excludeIds) =>
      wantedStore.listWanted(now, cooldownBefore, limit, excludeIds),
    id: (episode) => episode.episodeId,
    profileId: (episode) => episode.qualityProfileId,
    logIds: ({ episodeId }) => ({ episodeId }),
    profileLogIds: ({ seriesId }) => ({ seriesId }),
    // The store lists single-episode rows only, so the number is safe.
    query: (episode) =>
      `${episode.seriesTitle} S${pad2(episode.seasonNumber)}E${pad2(Number(episode.episodeNumber))}`,
    matches: (title, episode) => {
      const parsed = parseEpisodePath(title);
      return (
        parsed.kind === 'parsed' &&
        parsed.seasonNumber === episode.seasonNumber &&
        parsed.episodes.includes(Number(episode.episodeNumber)) &&
        titlesMatch(parseSeriesTitle(title), episode.seriesTitle)
      );
    },
    quality: QUALITY,
    rank: (title, qualities) => profileRank(parseQuality(title), qualities),
    grab: async (release, episode) => {
      const episodeIds = new Set([episode.episodeId]);
      const parsed = parseEpisodePath(release.title);
      if (parsed.kind === 'parsed' && parsed.episodes.length > 1) {
        const missing = await wantedStore.missingEpisodeIds(
          episode.seriesId,
          episode.seasonNumber,
          parsed.episodes,
        );
        for (const id of missing) {
          episodeIds.add(id);
        }
      }
      await grabService.grab(
        { ...release, seriesId: episode.seriesId },
        { episodeIds: [...episodeIds] },
      );
      return episodeIds;
    },
    byHand: {
      itemOf: async (seriesId, query) => {
        const parsed = parseEpisodePath(query);
        const [episode, ...others] = parsed.kind === 'parsed' ? parsed.episodes : [];
        return parsed.kind === 'parsed' && episode !== undefined && others.length === 0
          ? wantedStore.episodeId(seriesId, parsed.seasonNumber, episode)
          : null;
      },
      getTarget: (id) => wantedStore.getTarget(id),
      isSearchable: ({ episodeNumber }) => /^\d+$/.test(episodeNumber),
      isUpgrade: (stored, qualities, allowed) =>
        isUpgrade(parseEpisodeQuality(stored), qualities, allowed),
      improvesOn: (title, stored, qualities) => {
        const candidate = parseQuality(title);
        const current = parseEpisodeQuality(stored);
        return candidate !== null && current !== null && improvesOn(candidate, current, qualities);
      },
      fileRank: (stored) => {
        const quality = parseEpisodeQuality(stored);
        return quality && qualityRank(quality);
      },
      releaseRank: (title) => {
        const quality = parseQuality(title);
        return quality && qualityRank(quality);
      },
      fillsOnlyThis: (title) => {
        const parsed = parseEpisodePath(title);
        return parsed.kind === 'parsed' && parsed.episodes.length === 1;
      },
    },
  };
}

export function runTvWantedSearch(
  deps: TvWantedSearchDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<WantedSearchSummary> {
  return runWantedSweep(tvWantedSweep(deps), deps, logger);
}
