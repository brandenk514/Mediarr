import { MEDIA_REQUEST_MODULE, type MediaRequestModule } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import type { ModuleAccess } from '../playback/service.js';

export interface ShownModulesDeps {
  visibility: Pick<ModuleVisibilityStore, 'getHidden'>;
  mayOpenModule: ModuleAccess;
}

/** Of the modules whose titles come from TMDB, those that a user sees. */
export function createShownModules({ visibility, mayOpenModule }: ShownModulesDeps) {
  return async (session: SessionData): Promise<MediaRequestModule[]> => {
    const hidden = await visibility.getHidden();
    const shown: MediaRequestModule[] = [];
    for (const module of MEDIA_REQUEST_MODULE.options) {
      if (!hidden.includes(module) && (await mayOpenModule(session, module))) shown.push(module);
    }
    return shown;
  };
}
