import type { Router } from 'express';
import type { MediarrModule, ModuleContext } from '@mediarr/module-api';
import type { ModuleDto } from '@mediarr/shared';
import { API_PREFIX } from '@mediarr/shared';

export interface ModuleRegistry {
  register(mod: MediarrModule): void;
  list(): ModuleDto[];
  mounts(ctx: ModuleContext): { id: string; router: Router }[];
  startup(ctx: ModuleContext): Promise<void>;
}

export function createModuleRegistry(): ModuleRegistry {
  const modules = new Map<string, MediarrModule>();

  return {
    register(mod) {
      const { id } = mod.descriptor;
      if (modules.has(id)) {
        throw new Error(`Module "${id}" is already registered`);
      }
      modules.set(id, mod);
    },
    list() {
      return [...modules.values()].map((mod) => ({
        ...mod.descriptor,
        path: `${API_PREFIX}/modules/${mod.descriptor.id}`,
      }));
    },
    mounts(ctx) {
      return [...modules.entries()].map(([id, mod]) => ({ id, router: mod.createRouter(ctx) }));
    },
    async startup(ctx) {
      for (const mod of modules.values()) {
        await mod.onStartup?.(ctx);
      }
    },
  };
}