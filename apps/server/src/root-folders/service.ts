import type { RootFolderDto, RootFolderRequest } from '@mediarr/shared';
import type { RootFolderRow, RootFolderStore } from './store.js';

/** Static error codes only — never derived from user input or upstream bodies. */
export class RootFolderError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'RootFolderError';
  }
}

export interface RootFolderServiceDeps {
  store: RootFolderStore;
}

export interface RootFolderService {
  list(): Promise<RootFolderDto[]>;
  create(request: RootFolderRequest): Promise<RootFolderDto>;
  update(id: string, request: RootFolderRequest): Promise<RootFolderDto>;
  remove(id: string): Promise<void>;
}

function toDto(row: RootFolderRow): RootFolderDto {
  return {
    id: row.id,
    moduleId: row.moduleId,
    path: row.path,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Normalizes a root-folder path: absolute, no "." / ".." segments, no
 * control characters, redundant slashes collapsed and the trailing slash
 * removed. The filesystem is not touched — a folder may legitimately not
 * exist yet; the M3+ import pipelines create content inside it.
 */
export function normalizeRootFolderPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) {
    throw new RootFolderError(400, 'invalid_path');
  }
  for (const char of trimmed) {
    if (char.codePointAt(0)! < 0x20) {
      throw new RootFolderError(400, 'invalid_path');
    }
  }
  const segments = trimmed.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    throw new RootFolderError(400, 'invalid_path');
  }
  return `/${segments.join('/')}`;
}

/**
 * True when two normalized paths are equal or one is an ancestor of the
 * other at a path-segment boundary, so /media/tv and /media/tv-hd do NOT
 * overlap but /media/tv and /media/tv/shows do.
 */
export function rootFolderPathsOverlap(a: string, b: string): boolean {
  return a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
}

export function createRootFolderService(deps: RootFolderServiceDeps): RootFolderService {
  /**
   * Rejects a path that duplicates or overlaps an existing root folder.
   * Overlap is rejected rather than surfaced because an ambiguous mapping
   * would later have to be disambiguated by the import pipelines.
   */
  async function assertNoConflict(path: string, exceptId: string | null): Promise<void> {
    const rows = await deps.store.list();
    for (const row of rows) {
      if (row.id === exceptId) continue;
      if (row.path === path) {
        throw new RootFolderError(409, 'path_conflict');
      }
      if (rootFolderPathsOverlap(row.path, path)) {
        throw new RootFolderError(409, 'path_overlap');
      }
    }
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      const path = normalizeRootFolderPath(request.path);
      await assertNoConflict(path, null);
      const row = await deps.store.insert({ moduleId: request.moduleId, path });
      return toDto(row);
    },

    async update(id, request) {
      const existing = await deps.store.getById(id);
      if (!existing) {
        throw new RootFolderError(404, 'not_found');
      }
      const path = normalizeRootFolderPath(request.path);
      // Keeping this folder's own path (or only changing the module) is not
      // a conflict with itself.
      await assertNoConflict(path, id);
      const row = await deps.store.update(id, { moduleId: request.moduleId, path });
      if (!row) {
        throw new RootFolderError(404, 'not_found');
      }
      return toDto(row);
    },

    async remove(id) {
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new RootFolderError(404, 'not_found');
      }
    },
  };
}