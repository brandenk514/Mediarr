import { emailRoutes } from '../email/routes.js';
import { createEmailService } from '../email/service.js';
import { createEmailSettingsStore } from '../email/settings.js';
import { bookSendingRoutes, ereaderRoutes, sharedEreaderRoutes } from '../ereaders/routes.js';
import { createEreaderStore } from '../ereaders/store.js';
import type { AppDeps, Routes } from './context.js';
import { createModuleAccess } from './module-access.js';

/**
 * The mail server, and sending books with it (issue #442). Mounted before the
 * rest of `/books`, which is for admins only.
 */
export function setupEmail(routes: Routes, deps: AppDeps): void {
  const email = createEmailService({
    store: createEmailSettingsStore(deps.db),
    credentialKey: deps.config.credentialKey,
  });
  const store = createEreaderStore(deps.db);
  routes.admin('/email', emailRoutes(email));
  routes.admin('/books/shared-ereaders', sharedEreaderRoutes(store));
  routes.signedIn('/books/ereaders', ereaderRoutes({ store, email }));
  routes.signedIn(
    '/books/sending',
    bookSendingRoutes({
      store,
      email,
      mayOpenModule: createModuleAccess(deps),
      enqueue: deps.enqueueBookSend,
    }),
  );
}
