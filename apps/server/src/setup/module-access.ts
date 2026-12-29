import type { ModuleAccess } from '../playback/service.js';
import type { AppDeps } from './context.js';

/**
 * Who may open which module, for playing (#606) and progress (#607). Everyone
 * may open every module until #557 stores who may not; its check belongs here,
 * and then also ends streams that are running.
 */
export function createModuleAccess({ registry }: Pick<AppDeps, 'registry'>): ModuleAccess {
  return async (_session, moduleId) => registry.list().some(({ id }) => id === moduleId);
}
