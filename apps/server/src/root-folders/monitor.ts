import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import type { RootFolderState } from '@mediarr/shared';
import { errnoCode } from '../download-import/fsops.js';
import { FsGateError, type FsGate, type FsGateOptions } from '../media-files/fs-gate.js';

/**
 * What the server can do with each root folder (issue #604). A folder is
 * checked when it is saved, on a schedule, and before anything relies on it,
 * such as an import or a scan. The states are kept in memory: they describe
 * the mounts of this process, and a restart checks them again.
 */
export interface RootFolderStatus {
  state: RootFolderState;
  /** Null while the state is `unknown`. */
  checkedAt: Date | null;
}

export interface RootFolderMonitor {
  /** The last known state, without touching the disk. */
  status(path: string): RootFolderStatus;
  /**
   * Checks the folder now. `unknown` when other folders that do not answer
   * left no thread to do it: an older state may no longer be true.
   */
  check(path: string, options?: FsGateOptions): Promise<RootFolderStatus>;
  /** Forgets every folder that is not in the list. */
  keepOnly(paths: ReadonlySet<string>): void;
}

const UNKNOWN: RootFolderStatus = { state: 'unknown', checkedAt: null };

/**
 * Maps a rejected filesystem call to the state it answers (#604). Shared
 * with the storage collector (#513), so one problem never gets two names
 * across the server. The two reachable states — `writable` and
 * `read_only` — come from `inspectRootFolder`'s access checks, never from
 * an error, so they are outside this answer's type.
 */
export function stateOfError(
  error: unknown,
): Exclude<RootFolderState, 'writable' | 'read_only'> {
  switch (errnoCode(error)) {
    case 'ENOENT':
    case 'ENOTDIR':
    case 'ELOOP':
      return 'not_found';
    case 'EACCES':
    case 'EPERM':
      return 'no_permission';
    default:
      // A network drive that went away: ESTALE, ENOTCONN, EHOSTDOWN, EIO.
      return 'io_error';
  }
}

/** Follows symlinks: a symlinked media mount is a valid root folder. */
export async function inspectRootFolder(path: string): Promise<RootFolderState> {
  try {
    const stats = await stat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- the normalized root-folder path is user configuration; checking it is the point (issue #337)
    if (!stats.isDirectory()) {
      return 'not_a_directory';
    }
    // Using what is in a directory takes search (x) as well as read.
    await access(path, constants.R_OK | constants.X_OK);
  } catch (error) {
    return stateOfError(error);
  }
  try {
    await access(path, constants.W_OK);
    return 'writable';
  } catch (error) {
    const code = errnoCode(error);
    return code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
      ? 'read_only'
      : stateOfError(error);
  }
}

export function createRootFolderMonitor({
  gate,
  inspect = inspectRootFolder,
}: {
  gate: FsGate;
  inspect?: (path: string) => Promise<RootFolderState>;
}): RootFolderMonitor {
  const known = new Map<string, RootFolderStatus>();

  return {
    status: (path) => known.get(path) ?? UNKNOWN,

    async check(path, options) {
      let state: RootFolderState;
      try {
        state = await gate.run(path, () => inspect(path), options);
      } catch (error) {
        if (!(error instanceof FsGateError)) throw error;
        if (error.code === 'busy') {
          known.delete(path);
          return UNKNOWN;
        }
        state = 'unresponsive';
      }
      const status = { state, checkedAt: new Date() };
      known.set(path, status);
      return status;
    },

    keepOnly(paths) {
      for (const path of known.keys()) {
        if (!paths.has(path)) known.delete(path);
      }
    },
  };
}
