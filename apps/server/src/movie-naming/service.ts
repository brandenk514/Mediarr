import { MOVIE_NAMING_DEFAULT_FORMAT, parseMovieNamingFormat } from '@mediarr/shared';
import { renderMovieFileName } from '@mediarr/module-movies';
import { createNamingService, type NamingService } from '../naming/service.js';
import type { MovieNamingStore } from './store.js';

export { NamingError as MovieNamingError } from '../naming/service.js';

export type MovieNamingService = NamingService<'movieId'>;

/** Movie naming (#37): the shared service with the module's own format and renderer. */
export function createMovieNamingService({ store }: { store: MovieNamingStore }): MovieNamingService {
  return createNamingService({
    idField: 'movieId',
    defaultFormat: MOVIE_NAMING_DEFAULT_FORMAT,
    parse: parseMovieNamingFormat,
    store,
    getPreviewRow: (id) => store.getMoviePreviewRow(id),
    notFound: 'movie_not_found',
    render: (format, row) =>
      renderMovieFileName(format, {
        title: row.title,
        year: row.year,
      }),
    folder: (row) => row.path,
  });
}
