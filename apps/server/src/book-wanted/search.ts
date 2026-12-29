import { BOOK_QUALITY, type BookQuality } from '@mediarr/shared';
import {
  bestQuality,
  isUpgrade,
  meetsProfile,
  parseBookFileQualityOrNull,
  parseBookReleaseQuality,
  qualityRank,
} from '@mediarr/module-books';
import { releaseCarriesNames } from '../grabs/release-selection.js';
import type { DownloadGrabStore } from '../grabs/store.js';
import type { Logger } from '../lib/logger.js';
import {
  runWantedSweep,
  type WantedSearchSummary,
  type WantedSweep,
  type WantedSweepDeps,
} from '../wanted-search/sweep.js';
import type { BookWantedRow, BookWantedStore } from './store.js';

export {
  FAILED_GRAB_COOLDOWN_MS as BOOK_FAILED_GRAB_COOLDOWN_MS,
  WANTED_SEARCH_BUDGET as BOOK_WANTED_SEARCH_BUDGET,
  WANTED_SEARCH_INTERVAL_MS as BOOK_WANTED_SEARCH_INTERVAL_MS,
} from '../wanted-search/sweep.js';

export interface BookWantedSearchDeps extends WantedSweepDeps {
  wantedStore: BookWantedStore;
  grabStore: Pick<
    DownloadGrabStore,
    'grabsByGuids' | 'inFlightBookIds' | 'recentlyImportedBookIds'
  >;
}

/**
 * Wanted-book auto-search (#176). A release must name both the author and
 * the book, wherever they sit in its title. There is no year rule:
 * editions and reprints of a tracked book are legitimate grabs.
 */
export function bookWantedSweep({
  wantedStore,
  grabStore,
  grabService,
}: Pick<BookWantedSearchDeps, 'wantedStore' | 'grabStore' | 'grabService'>): WantedSweep<
  BookWantedRow,
  BookQuality
> {
  return {
    module: 'books',
    label: 'Books',
    item: 'a book',
    inFlightIds: () => grabStore.inFlightBookIds(),
    recentlyImportedIds: (since) => grabStore.recentlyImportedBookIds(since),
    listWanted: (_now, cooldownBefore, limit, excludeIds) =>
      wantedStore.listWanted(cooldownBefore, limit, excludeIds),
    id: (book) => book.bookId,
    profileId: (book) => book.authorQualityProfileId,
    logIds: ({ bookId }) => ({ bookId }),
    // The query shape book indexers answer best.
    query: (book) => `${book.authorName} ${book.bookTitle}`,
    matches: (title, book) =>
      releaseCarriesNames(title, [book.authorName, book.bookTitle]),
    quality: BOOK_QUALITY,
    complies: (title, qualities) => meetsProfile(parseBookReleaseQuality(title), qualities),
    grab: async (release, { bookId }) => {
      await grabService.grab({ ...release, bookId });
    },
    byHand: {
      // Only the best edition counts: an upgrade leaves the others in place.
      getTarget: async (id) => {
        const target = await wantedStore.getTarget(id);
        if (target === null) return null;
        const best = bestQuality(
          target.qualities.map(parseBookFileQualityOrNull).filter((quality) => quality !== null),
        );
        return { ...target, qualities: best === null ? [] : [best] };
      },
      isUpgrade: (stored, qualities, allowed) =>
        isUpgrade(parseBookFileQualityOrNull(stored), qualities, allowed),
      fileRank: (stored) => {
        const quality = parseBookFileQualityOrNull(stored);
        return quality && qualityRank(quality);
      },
      releaseRank: (title) => {
        const quality = parseBookReleaseQuality(title);
        return quality && qualityRank(quality);
      },
    },
  };
}

export function runBookWantedSearch(
  deps: BookWantedSearchDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<WantedSearchSummary> {
  return runWantedSweep(bookWantedSweep(deps), deps, logger);
}
