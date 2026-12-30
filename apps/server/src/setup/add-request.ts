import { createBooksAddStore, createBooksLibraryStore } from '@mediarr/module-books';
import {
  createMovieAddStore,
  createMovieImportStore,
  createMovieLibraryStore,
  createMovieRefreshStore,
} from '@mediarr/module-movies';
import {
  createMusicAddStore,
  createMusicImportStore,
  createMusicLibraryStore,
} from '@mediarr/module-music';
import { createTvAddStore, createTvRefreshStore, createTvSeriesStore } from '@mediarr/module-tv';
import { createAddRequestService, type AddRequestService } from '../mcp/add-request.js';
import { createMovieSettingsStore } from '../movie-settings/store.js';
import type { AppDeps } from './context.js';

/**
 * Adding a title that is not in the library, for the MCP tools (#218, #219) and
 * for approved requests (#343). One per process: it remembers which series it
 * has yet to finish.
 */
export function createAddRequest(deps: AppDeps): AddRequestService {
  return createAddRequestService({
    tvMetadataProvider: deps.metadataProviders.tvMetadataProvider,
    movieMetadataProvider: deps.metadataProviders.movieMetadataProvider,
    tvAddStore: createTvAddStore(deps.db),
    tvRefreshStore: createTvRefreshStore(deps.db),
    movieAddStore: createMovieAddStore(deps.db),
    movieImportStore: createMovieImportStore(deps.db),
    movieRefreshStore: createMovieRefreshStore(deps.db),
    // The release-date country the add flow's getMovie asks for (#519).
    movieSettings: createMovieSettingsStore(deps.db),
    tvSeriesStore: createTvSeriesStore(deps.db),
    movieLibraryStore: createMovieLibraryStore(deps.db),
    musicMetadataProvider: deps.metadataProviders.musicMetadataProvider,
    booksMetadataProvider: deps.metadataProviders.booksMetadataProvider,
    musicAddStore: createMusicAddStore(deps.db),
    musicImportStore: createMusicImportStore(deps.db),
    booksAddStore: createBooksAddStore(deps.db),
    musicLibraryStore: createMusicLibraryStore(deps.db),
    booksLibraryStore: createBooksLibraryStore(deps.db),
    logger: deps.logger,
  });
}
