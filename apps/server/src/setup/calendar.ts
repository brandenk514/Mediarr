import { createCalendarHandler } from '../calendar/routes.js';
import { createCalendarService } from '../calendar/service.js';
import { createCalendarStore } from '../calendar/store.js';
import type { AppDeps, Routes } from './context.js';

/**
 * The cross-module calendar (#596): a global resource, so it mounts under
 * its own top-level path (#596's namespace decision) — the per-module
 * rules it composes come from the modules themselves. Signed-in, not
 * admin: like the TV calendar (#102) it is a read over the tracked
 * library, and per-user module access (#557) narrows it later.
 */
export function setupCalendar(routes: Routes, deps: AppDeps): void {
  const service = createCalendarService(createCalendarStore(deps.db));
  routes.signedInGet('/calendar', createCalendarHandler({ buildItems: service.buildItems }));
}