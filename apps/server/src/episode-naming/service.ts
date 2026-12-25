import { EPISODE_NAMING_DEFAULT_FORMAT, parseEpisodeNamingFormat } from '@mediarr/shared';
import { renderEpisodeFileName } from '@mediarr/module-tv';
import { createNamingService, type NamingService } from '../naming/service.js';
import type { EpisodeNamingStore } from './store.js';

export { NamingError as EpisodeNamingError } from '../naming/service.js';

export type EpisodeNamingService = NamingService<'episodeId'>;

/** Episode naming (#111): the shared service with the module's own format and renderer. */
export function createEpisodeNamingService({ store }: { store: EpisodeNamingStore }): EpisodeNamingService {
  return createNamingService({
    idField: 'episodeId',
    defaultFormat: EPISODE_NAMING_DEFAULT_FORMAT,
    parse: parseEpisodeNamingFormat,
    store,
    getPreviewRow: (id) => store.getEpisodePreviewRow(id),
    notFound: 'episode_not_found',
    render: (format, row) =>
      renderEpisodeFileName(format, {
        seriesTitle: row.seriesTitle,
        seasonNumber: row.seasonNumber,
        episodeNumber: row.episodeNumber,
        title: row.title,
      }),
    folder: (row) => row.seriesPath,
  });
}
