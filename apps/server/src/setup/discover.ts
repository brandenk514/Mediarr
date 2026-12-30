import { discoverPreferencesRoutes, discoverSettingsRoutes } from '../discover/routes.js';
import { createDiscoverSettingsStore } from '../discover/settings.js';
import type { AppDeps, Routes } from './context.js';

/** What Discover shows (#522); its titles are on the routes of the module. */
export function setupDiscover(routes: Routes, deps: AppDeps): void {
  const store = createDiscoverSettingsStore(deps.db);
  routes.admin('/discover/settings', discoverSettingsRoutes(store));
  routes.signedIn('/discover/preferences', discoverPreferencesRoutes(store));
}
