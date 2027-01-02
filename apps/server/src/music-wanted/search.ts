import { MUSIC_QUALITY, type MusicQuality } from '@mediarr/shared';
import {
  improvesOn,
  isUpgrade,
  parseMusicFileQualityOrNull,
  parseMusicReleaseQuality,
  profileRank,
  qualityRank,
} from '@mediarr/module-music';
import { releaseCarriesNames } from '../grabs/release-selection.js';
import type { DownloadGrabStore } from '../grabs/store.js';
import type { Logger } from '../lib/logger.js';
import {
  runWantedSweep,
  type WantedSearchSummary,
  type WantedSweep,
  type WantedSweepDeps,
} from '../wanted-search/sweep.js';
import type { MusicWantedRow, MusicWantedStore } from './store.js';

export {
  FAILED_GRAB_COOLDOWN_MS as MUSIC_FAILED_GRAB_COOLDOWN_MS,
  WANTED_SEARCH_BUDGET as MUSIC_WANTED_SEARCH_BUDGET,
  WANTED_SEARCH_INTERVAL_MS as MUSIC_WANTED_SEARCH_INTERVAL_MS,
} from '../wanted-search/sweep.js';

export interface MusicWantedSearchDeps extends WantedSweepDeps {
  wantedStore: MusicWantedStore;
  grabStore: Pick<
    DownloadGrabStore,
    'grabsByGuids' | 'inFlightAlbumIds' | 'recentlyImportedIds'
  >;
}

/**
 * Wanted-album auto-search (#161). A release must name both the artist and
 * the album, wherever they sit in its title. There is no year rule:
 * reissues and editions of a tracked album are legitimate grabs.
 */
export function musicWantedSweep({
  wantedStore,
  grabStore,
  grabService,
}: Pick<MusicWantedSearchDeps, 'wantedStore' | 'grabStore' | 'grabService'>): WantedSweep<
  MusicWantedRow,
  MusicQuality
> {
  return {
    module: 'music',
    label: 'Music',
    item: 'an album',
    inFlightIds: () => grabStore.inFlightAlbumIds(),
    listWanted: (_now, cooldownBefore, limit, excludeIds) =>
      wantedStore.listWanted(cooldownBefore, limit, excludeIds),
    id: (album) => album.albumId,
    profileId: (album) => album.artistQualityProfileId,
    logIds: ({ albumId }) => ({ albumId }),
    // The query shape music indexers answer best.
    query: (album) => `${album.artistName} ${album.albumTitle}`,
    matches: (title, album) =>
      releaseCarriesNames(title, [album.artistName, album.albumTitle]),
    quality: MUSIC_QUALITY,
    rank: (title, qualities) => profileRank(parseMusicReleaseQuality(title), qualities),
    grab: async (release, { albumId }) => {
      await grabService.grab({ ...release, albumId });
    },
    byHand: {
      getTarget: (id) => wantedStore.getTarget(id),
      isUpgrade: (stored, qualities, allowed) =>
        isUpgrade(parseMusicFileQualityOrNull(stored), qualities, allowed),
      improvesOn: (title, stored, qualities) => {
        const candidate = parseMusicReleaseQuality(title);
        const current = parseMusicFileQualityOrNull(stored);
        return candidate !== null && current !== null && improvesOn(candidate, current, qualities);
      },
      fileRank: (stored) => {
        const quality = parseMusicFileQualityOrNull(stored);
        return quality && qualityRank(quality);
      },
      releaseRank: (title) => {
        const quality = parseMusicReleaseQuality(title);
        return quality && qualityRank(quality);
      },
    },
  };
}

export function runMusicWantedSearch(
  deps: MusicWantedSearchDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<WantedSearchSummary> {
  return runWantedSweep(musicWantedSweep(deps), deps, logger);
}
