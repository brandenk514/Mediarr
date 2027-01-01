import { libraryMatchRoutes } from '../library-match/routes.js';
import type { AppDeps, Routes } from './context.js';

/** Matching an older library to the media folders (issue #648). */
export function setupLibraryMatch(routes: Routes, deps: AppDeps): void {
  routes.admin('/library-match', libraryMatchRoutes(deps.libraryMatch));
}
