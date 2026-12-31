import { Router } from 'express';
import {
  FILE_IDS_REQUEST,
  MATCH_FILES_REQUEST,
  TITLE_FILES_QUERY,
  TITLE_GUESSES_REQUEST,
  TITLE_SEARCH_REQUEST,
  UNMATCHED_LIST_QUERY,
  type UnmatchedListDto,
} from '@mediarr/shared';
import { sessionRoute } from '../lib/session-route.js';
import { toEntries } from './entries.js';
import type { FileMatcher } from './match.js';
import type { UnmatchedFileStore } from './store.js';
import type { TitleFiles } from './title-files.js';
import type { TitleFinder } from './titles.js';

export interface UnmatchedFileRouteDeps {
  store: Pick<UnmatchedFileStore, 'counts' | 'files' | 'ignore' | 'stopIgnoring'>;
  finder: TitleFinder;
  matcher: FileMatcher;
  startIdentify(): Promise<void>;
}

/** Files that Mediarr could not match, and what a person decides about them (#645); for admins only. */
export function unmatchedFileRoutes({
  store,
  finder,
  matcher,
  startIdentify,
}: UnmatchedFileRouteDeps): Router {
  const router = Router();
  router.get(
    '/',
    sessionRoute(UNMATCHED_LIST_QUERY, 'query', async ({ list }): Promise<UnmatchedListDto> => {
      const [counts, files] = await Promise.all([store.counts(), store.files(list)]);
      return { counts, entries: toEntries(files) };
    }),
  );
  // Both take ids that would not fit into an address.
  router.post(
    '/guesses',
    sessionRoute(TITLE_GUESSES_REQUEST, 'body', ({ module, fileIds }) =>
      finder.guesses(module, fileIds),
    ),
  );
  router.post(
    '/titles',
    sessionRoute(TITLE_SEARCH_REQUEST, 'body', ({ module, query, fileIds }) =>
      finder.search(module, query, fileIds),
    ),
  );
  router.post('/match', sessionRoute(MATCH_FILES_REQUEST, 'body', (request) => matcher.match(request)));
  router.post('/undo', sessionRoute(FILE_IDS_REQUEST, 'body', ({ fileIds }) => matcher.undo(fileIds)));
  router.post('/ignore', sessionRoute(FILE_IDS_REQUEST, 'body', ({ fileIds }) => store.ignore(fileIds)));
  router.post(
    '/stop-ignoring',
    sessionRoute(FILE_IDS_REQUEST, 'body', async ({ fileIds }) => {
      const { hasNew } = await store.stopIgnoring(fileIds);
      if (hasNew) await startIdentify();
    }),
  );
  return router;
}

/** The files of one title, for its Manage tab (#645); for admins only. */
export function titleFileRoutes(files: TitleFiles): Router {
  const router = Router();
  router.get(
    '/',
    sessionRoute(TITLE_FILES_QUERY, 'query', async (title) => ({ files: await files.list(title) })),
  );
  router.post('/scan', sessionRoute(TITLE_FILES_QUERY, 'body', (title) => files.scan(title)));
  return router;
}
