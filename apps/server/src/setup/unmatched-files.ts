import { createWorkCatalogs } from '@mediarr/module-discover';
import { CodedError } from '../lib/coded-error.js';
import { createProbe } from '../library-details/ffprobe.js';
import { createFileReader } from '../library-details/reader.js';
import { createFileDetailsStore } from '../library-details/store.js';
import { createMusicReader } from '../library-identify/music-reader.js';
import type { AddRequestService } from '../mcp/add-request.js';
import {
  createMediaFileAccess,
  MediaFileError,
  type MediaFileErrorCode,
} from '../media-files/access.js';
import { createRootFolderStore } from '../root-folders/store.js';
import { createFileMatcher } from '../unmatched-files/match.js';
import { titleFileRoutes, unmatchedFileRoutes } from '../unmatched-files/routes.js';
import { createUnmatchedFileStore } from '../unmatched-files/store.js';
import { createTitleFiles } from '../unmatched-files/title-files.js';
import { createTitleFinder } from '../unmatched-files/titles.js';
import type { AppDeps, Routes } from './context.js';

/** The answers that stay: there is no such file, so there are no tags either. */
const NOTHING_TO_READ: readonly MediaFileErrorCode[] = [
  'file_not_found',
  'file_outside_root_folder',
  'not_a_file',
];

/** Files without a title, and the files that a title has (#645): admins only, since both show paths. */
export function setupUnmatchedFiles(
  routes: Routes,
  deps: AppDeps,
  addRequest: AddRequestService,
): void {
  const { db, startLibraryIdentify: startIdentify } = deps;
  const { movieMetadataProvider, tvMetadataProvider, musicMetadataProvider, booksMetadataProvider } =
    deps.metadataProviders;
  const access = createMediaFileAccess({
    rootFolderStore: createRootFolderStore(db),
    gate: deps.fsGate,
  });
  const details = createFileDetailsStore(db);
  const readMusic = createMusicReader({
    fileReader: createFileReader({ store: details, access, probe: createProbe() }),
    store: details,
  });
  const store = createUnmatchedFileStore(db);
  routes.admin(
    '/unmatched-files',
    unmatchedFileRoutes({
      store,
      finder: createTitleFinder({
        store,
        movies: movieMetadataProvider,
        tv: tvMetadataProvider,
        works: createWorkCatalogs({ music: musicMetadataProvider, books: booksMetadataProvider }),
      }),
      matcher: createFileMatcher({
        db,
        addRequest,
        tv: tvMetadataProvider,
        async readTags(id) {
          try {
            return (await readMusic({ id })).tags;
          } catch (error) {
            if (!(error instanceof MediaFileError)) throw error;
            if (NOTHING_TO_READ.includes(error.code)) return null;
            // Its disk may answer later. Without the tags the file could end
            // up at the wrong track, and nothing would look at it again.
            throw new CodedError(503, 'files_unreadable');
          }
        },
        startIdentify,
      }),
      startIdentify,
    }),
  );
  routes.admin(
    '/title-files',
    titleFileRoutes(createTitleFiles({ db, trigger: deps.libraryScanTrigger })),
  );
}
