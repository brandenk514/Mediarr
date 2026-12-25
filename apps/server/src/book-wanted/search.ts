import { BOOK_QUALITY } from '@mediarr/shared';
import { meetsProfile, parseBookReleaseQuality } from '@mediarr/module-books';
import { releaseCarriesNames } from '../grabs/release-selection.js';
import type { DownloadGrabStore } from '../grabs/store.js';
import type { Logger } from '../lib/logger.js';
import {
  runWantedSweep,
  type WantedSearchSummary,
  type WantedSweepDeps,
} from '../wanted-search/sweep.js';
import type { BookWantedStore } from './store.js';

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
export function runBookWantedSearch(
  deps: BookWantedSearchDeps,
  logger: Pick<Logger, 'warn'>,
): Promise<WantedSearchSummary> {
  const { wantedStore, grabStore, grabService } = deps;
  return runWantedSweep(
    {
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
    },
    deps,
    logger,
  );
}
