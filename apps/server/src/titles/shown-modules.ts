import type { MediaRequestModule } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import type { ModuleAccess } from '../playback/service.js';

export interface ShownModulesDeps {
  visibility: Pick<ModuleVisibilityStore, 'getHidden'>;
  mayOpenModule: ModuleAccess;
}

/** Of these modules, those that a user sees. */
export function createShownModules<M extends MediaRequestModule>(
  { visibility, mayOpenModule }: ShownModulesDeps,
  modules: readonly M[],
) {
  return async (session: SessionData): Promise<M[]> => {
    const hidden = await visibility.getHidden();
    const shown: M[] = [];
    for (const module of modules) {
      if (!hidden.includes(module) && (await mayOpenModule(session, module))) shown.push(module);
    }
    return shown;
  };
}
