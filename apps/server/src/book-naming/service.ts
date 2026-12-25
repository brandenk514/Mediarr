import { BOOK_NAMING_DEFAULT_FORMAT, parseBookNamingFormat } from '@mediarr/shared';
import { renderBookEditionFileName } from '@mediarr/module-books';
import { createNamingService, type NamingService } from '../naming/service.js';
import type { BookNamingStore } from './store.js';

export { NamingError as BookNamingError } from '../naming/service.js';

export type BookNamingService = NamingService<'editionId'>;

/** Book naming (#45): the shared service with the module's own format and renderer. */
export function createBookNamingService({ store }: { store: BookNamingStore }): BookNamingService {
  return createNamingService({
    idField: 'editionId',
    defaultFormat: BOOK_NAMING_DEFAULT_FORMAT,
    parse: parseBookNamingFormat,
    store,
    getPreviewRow: (id) => store.getEditionPreviewRow(id),
    notFound: 'edition_not_found',
    render: (format, row) =>
      renderBookEditionFileName(format, {
        author: row.authorName,
        title: row.bookTitle,
        year: row.year,
      }),
    folder: (row) => row.authorPath,
  });
}
