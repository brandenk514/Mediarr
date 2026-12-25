import { monitoredToggle } from '../management/service.js';
import type { BookAdminStore } from './store.js';

export { ManagementError as BookManagementError } from '../management/service.js';

export interface BookManagementServiceDeps {
  store: BookAdminStore;
}

export interface BookManagementService {
  setAuthorMonitored(
    authorId: string,
    monitored: boolean,
  ): Promise<{ authorId: string; monitored: boolean }>;
  setBookMonitored(bookId: string, monitored: boolean): Promise<{ bookId: string; monitored: boolean }>;
}

export function createBookManagementService(
  deps: BookManagementServiceDeps,
): BookManagementService {
  return {
    setAuthorMonitored: monitoredToggle('authorId', 'author_not_found', (id, monitored) =>
      deps.store.setAuthorMonitored(id, monitored),
    ),

    setBookMonitored: monitoredToggle('bookId', 'book_not_found', (id, monitored) =>
      deps.store.setBookMonitored(id, monitored),
    ),
  };
}
