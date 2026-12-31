import type {
  RootFolderCheckRequest,
  RootFolderCheckResponse,
  RootFolderDto,
  RootFolderRequest,
  RootFolderState,
} from '@mediarr/shared';
import type { RootFolderMonitor } from './monitor.js';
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

/**
 * What a save answers for a folder that cannot be used (issue #337). Reading
 * is enough to scan and play, so a read-only folder is saved (issue #604).
 */
const SAVE_ERRORS: Readonly<
  Record<Exclude<RootFolderState, 'writable' | 'read_only'>, [status: number, code: string]>
> = {
  not_found: [400, 'path_not_found'],
  not_a_directory: [400, 'not_a_directory'],
  no_permission: [400, 'path_not_readable'],
  unresponsive: [503, 'path_unresponsive'],
  io_error: [503, 'path_io_error'],
  // Other folders that do not answer kept this one from being checked.
  unknown: [503, 'path_not_checked'],
};

export interface RootFolderServiceDeps {
  store: RootFolderStore;
  monitor: Pick<RootFolderMonitor, 'check' | 'status'>;
  /** After a folder is added, moved or removed (#647): the folder watcher
   * follows along without a restart. Run-and-forgotten — watching a large
   * folder takes as long as it takes, and a save must not wait for it. */
  onChanged?: () => void | Promise<void>;
  /** After a save that brings other files (#645): they are looked for at once.
   * Run-and-forgotten as well; the schedule covers a scan that did not start. */
  scan?: (rootFolderId: string) => unknown;
}

export interface RootFolderService {
  list(): Promise<RootFolderDto[]>;
  create(request: RootFolderRequest): Promise<RootFolderDto>;
  update(id: string, request: RootFolderRequest): Promise<RootFolderDto>;
  remove(id: string): Promise<void>;
  /** Looks at a path that is not saved yet; throws like a save when it conflicts. */
  checkPath(request: RootFolderCheckRequest): Promise<RootFolderCheckResponse>;
  /** Looks at a saved folder again. */
  check(id: string): Promise<RootFolderDto>;
}

/**
 * Normalizes a root-folder path: absolute, no "." / ".." segments, no
 * control characters, redundant slashes collapsed and the trailing slash
 * removed. Normalization itself never touches the filesystem — the
 * check that the server can read the folder is the monitor's (issues #337,
 * #604), which the service runs whenever a save sets a new path.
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
  /** Tells the watcher about a saved folder (#647). Run-and-forgotten: the
   * save stands whatever the watcher makes of it, and the schedule covers
   * the folder until the next reconcile. */
  function notifyChanged(): void {
    try {
      void Promise.resolve(deps.onChanged?.()).catch(() => {
        // A watcher that cannot be told is no reason to fail the save.
      });
    } catch {
      // The callback threw before it could answer with a promise.
    }
  }

  function startScan(id: string): void {
    void (async () => deps.scan?.(id))().catch(() => {
      // The same as above: the save stands.
    });
  }

  function toDto(row: RootFolderRow): RootFolderDto {
    const { state, checkedAt } = deps.monitor.status(row.path);
    return {
      id: row.id,
      moduleId: row.moduleId,
      path: row.path,
      createdAt: row.createdAt.toISOString(),
      state,
      checkedAt: checkedAt?.toISOString() ?? null,
    };
  }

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

  /**
   * Save-time check that the server can read the folder (issue #337). Sonarr offers to
   * create a missing root folder when it is saved; Mediarr deliberately
   * does NOT auto-create: in a containerized deployment `mkdir -p` on a
   * path whose host directory is not mounted would create a directory in
   * the container's writable layer that silently vanishes on the next
   * rebuild — content imported into it would be lost. Rejecting the save
   * sends the operator to the mount instead of to a failed import later.
   */
  async function assertPathUsable(path: string): Promise<void> {
    const { state } = await deps.monitor.check(path);
    if (state !== 'writable' && state !== 'read_only') {
      // eslint-disable-next-line security/detect-object-injection -- state comes from the RootFolderState enum
      throw new RootFolderError(...SAVE_ERRORS[state]);
    }
  }

  /**
   * Runs the conflict check and the write as one step. The check can take
   * seconds on a slow mount, so a check made before it may be out of date by
   * the time the row is written, and the database only enforces exact-path
   * uniqueness. The API runs in a single process, so a queue is enough.
   */
  let lastWrite: Promise<unknown> = Promise.resolve();
  function writeUnlessConflict<T>(
    path: string,
    exceptId: string | null,
    write: () => Promise<T>,
  ): Promise<T> {
    const result = lastWrite.then(async () => {
      await assertNoConflict(path, exceptId);
      return write();
    });
    // A failed save must not block the ones queued behind it.
    lastWrite = result.catch(() => undefined);
    return result;
  }

  return {
    async list() {
      const rows = await deps.store.list();
      return rows.map(toDto);
    },

    async create(request) {
      const path = normalizeRootFolderPath(request.path);
      await assertNoConflict(path, null);
      await assertPathUsable(path);
      const row = await writeUnlessConflict(path, null, () =>
        deps.store.insert({ moduleId: request.moduleId, path }),
      );
      notifyChanged();
      startScan(row.id);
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
      // An unchanged path is not re-verified: changing only the module must
      // work while the mount is offline.
      if (path !== existing.path) {
        await assertPathUsable(path);
      }
      const hasOtherFiles = path !== existing.path || request.moduleId !== existing.moduleId;
      const row = await writeUnlessConflict(path, id, () =>
        deps.store.update(id, { moduleId: request.moduleId, path }),
      );
      if (!row) {
        throw new RootFolderError(404, 'not_found');
      }
      notifyChanged();
      if (hasOtherFiles) startScan(id);
      return toDto(row);
    },

    async checkPath({ path: raw, rootFolderId }) {
      const path = normalizeRootFolderPath(raw);
      await assertNoConflict(path, rootFolderId ?? null);
      return { path, state: (await deps.monitor.check(path)).state };
    },

    async check(id) {
      const row = await deps.store.getById(id);
      if (!row) {
        throw new RootFolderError(404, 'not_found');
      }
      await deps.monitor.check(row.path);
      return toDto(row);
    },

    async remove(id) {
      const removed = await deps.store.remove(id);
      if (!removed) {
        throw new RootFolderError(404, 'not_found');
      }
      notifyChanged();
    },
  };
}