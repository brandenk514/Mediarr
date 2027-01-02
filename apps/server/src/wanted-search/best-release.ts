import type { WantedModule } from '@mediarr/shared';
import type { IndexerSearch } from '@mediarr/module-api';
import { searchErrorCode } from '../grabs/release-selection.js';
import type { Logger } from '../lib/logger.js';
import type { ModuleGet } from './get.js';

/**
 * The release search of the modules (#78), which also says which release
 * Mediarr would take by itself when the search is for a title (#763).
 */
export function withBestRelease(
  indexerSearch: IndexerSearch,
  modules: Record<WantedModule, Pick<ModuleGet, 'best'>>,
  logger: Pick<Logger, 'warn'>,
): IndexerSearch {
  const byModule = new Map<string, Pick<ModuleGet, 'best'>>(Object.entries(modules));
  return {
    async search({ titleId, ...query }) {
      const response = await indexerSearch.search(query);
      const module = byModule.get(query.mediaType);
      if (titleId === undefined || module === undefined) return response;
      try {
        const best = await module.best(titleId, query.query, response.results);
        return best === null ? response : { ...response, best: response.results.indexOf(best) };
      } catch (error) {
        // The releases are what was asked for; the mark is only a help.
        logger.warn(
          { module: query.mediaType, code: searchErrorCode(error) },
          'Could not tell the best release of a search',
        );
        return response;
      }
    },
  };
}
