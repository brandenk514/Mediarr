import { wantedGetRoutes } from '../wanted-search/routes.js';
import type { AppDeps, Routes } from './context.js';

/** Getting missing titles, and better files, by hand (issue #595). */
export function setupWanted(routes: Routes, deps: AppDeps): void {
  routes.admin('/wanted', wantedGetRoutes({ gets: deps.wantedGets }));
}
