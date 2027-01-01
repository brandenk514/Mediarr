import { librarySourceRoutes } from '../library-source/routes.js';
import type { AppDeps, Routes } from './context.js';

/** The switch from a media server to the media folders (issue #646). */
export function setupLibrarySource(routes: Routes, deps: AppDeps): void {
  routes.admin('/library-source', librarySourceRoutes(deps.librarySource));
}
