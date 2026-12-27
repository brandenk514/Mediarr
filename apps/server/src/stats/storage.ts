import { stat, statfs } from 'node:fs/promises';
import type {
  RootFolderModule,
  StorageFolderReason,
  SystemStorageDto,
  SystemStorageRootFolderDto,
  SystemStorageUnavailableDto,
} from '@mediarr/shared';
import { FsGateError, type FsGate } from '../media-files/fs-gate.js';
import { stateOfError } from '../root-folders/monitor.js';

/**
 * The storage collector (M19, issue #513): the disk space behind the
 * configured root folders, measured with statfs over each path. The Docker
 * tier's volume figures (#267) never see bind-mounted media — and the media
 * directory is a bind mount in every deployment — so the filesystem that
 * fills up and stops imports is measured here instead. statfs only: M18's
 * decision against walking root folders and summing file sizes still stands.
 *
 * Every check runs through the process's shared filesystem gate (#604), the
 * same instance the root-folder monitor checks with: a filesystem call on a
 * dead network mount cannot be cancelled and pins a libuv thread until the
 * mount answers, so the gate hands each folder one thread at a time, caps
 * what all folders together may hold, and answers immediately — this
 * folder's check overdue, or every thread held by other folders' stuck
 * checks — while a stuck check is still pending. A page of offline folders
 * therefore can never take the server's threads, and a stalled folder is
 * never re-checked. Per-folder faults degrade to the root-folder states
 * (#604), the monitor's own vocabulary — one bad folder never fails the
 * assembled reading — while a fault in the root-folder listing itself fails
 * the whole reading like every other source (#266).
 */

/** One folder's reading: the device it lives on, and the filesystem's `df` figures. */
export interface StorageFolderStats {
  /** The device id (st_dev); folders sharing one share a storage entry. */
  dev: number;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
}

/** A configured root folder as the collector needs it — the store's row, narrowed. */
export interface StorageRootFolder {
  moduleId: RootFolderModule;
  path: string;
}

/**
 * A folder's check result: the reading, or the static reason it could not be
 * measured. Never a rejection — one bad folder must not be able to fail the
 * reading (#513).
 */
type FolderOutcome =
  | { ok: true; stats: StorageFolderStats }
  | { ok: false; reason: StorageFolderReason };

export interface StorageCollectorDeps {
  /**
   * The configured root folders. The wiring reads them from the database; a
   * fault here fails the whole reading, like any other source (#266) — only
   * per-folder faults degrade.
   */
  listRootFolders: () => Promise<StorageRootFolder[]>;
  /**
   * The process's shared filesystem gate (#604): the same instance the
   * root-folder monitor checks through, so the two never hand out the same
   * threads twice. Every probe runs inside it — one folder gets one thread
   * at a time, a time limit includes the wait, and a folder whose check is
   * overdue is answered immediately until that check returns.
   */
  gate: FsGate;
  /**
   * The filesystem seam: one folder's stat + statfs reading, rejecting with
   * the errno-bearing error — or the probe's own non-directory answer. The
   * default measures a real path; the tests inject the answer — or a hang.
   * The task makes its calls one after another: the gate gives it one
   * thread.
   */
  probeFolder?: (path: string) => Promise<StorageFolderStats>;
}

export interface StorageCollector {
  /** The storage section's current reading (#513). */
  stats(): Promise<SystemStorageDto>;
}

/**
 * The probe's answer for a path that is not a directory: stat() succeeds, so
 * no errno describes it, and the state is decided here the way the
 * root-folder monitor's inspect decides it (#604) — the storage section and
 * the root-folder list answer `not_a_directory` for the same path.
 */
class NotADirectoryError extends Error {
  constructor() {
    super('not a directory');
    this.name = 'NotADirectoryError';
  }
}

/** The statfs reading's shape the `df` arithmetic reads. */
interface FilesystemUsage {
  blocks: number;
  bfree: number;
  bavail: number;
  bsize: number;
  /** The fundamental block size; runtimes without it fall back to `bsize`. */
  frsize?: number;
}

/**
 * `df`'s own arithmetic over a statfs reading: total is the whole
 * filesystem, used the allocated share, and available the `bavail` blocks —
 * the space the server's user can still write. That is what makes the
 * figures agree with `df` inside the container (#513's acceptance).
 *
 * The block size is `frsize` where the runtime reports it. Node only reports
 * `frsize` since 26.1, and `package.json` allows Node 24, where the field is
 * `undefined` — every figure would then be `NaN`, which arrives as `null`
 * and does not fit the DTO. `bsize` is the same number on the common Linux
 * filesystems, so it stands in where `frsize` is absent.
 */
export function usageToStats(dev: number, usage: FilesystemUsage): StorageFolderStats {
  const blockSize = usage.frsize ?? usage.bsize;
  return {
    dev,
    totalBytes: usage.blocks * blockSize,
    usedBytes: (usage.blocks - usage.bfree) * blockSize,
    availableBytes: usage.bavail * blockSize,
  };
}

/**
 * The default seam. stat() answers the device — statfs does not report one —
 * and statfs answers the space, one after the other: a gate task is given
 * one thread, so the two calls must not run at once (#604). stat() follows
 * symlinks, like the save-time probe and the root-folder monitor: a
 * symlinked media mount is a valid root folder.
 */
async function probeFolderStats(path: string): Promise<StorageFolderStats> {
  const stats = await stat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- the normalized root-folder path is user configuration; measuring it is the point (issue #513)
  if (!stats.isDirectory()) {
    throw new NotADirectoryError();
  }
  const usage = await statfs(path);
  return usageToStats(stats.dev, usage);
}

/**
 * A folder's fault becomes its reason code (#513). The gate's own answers
 * come first: `busy` means other folders that do not answer hold every
 * thread, so nothing is known about this one — `unknown`, the monitor's
 * answer for the same situation (#604) — and a check that outlived its
 * budget is `unresponsive`. The probe's non-directory answer is the
 * monitor's `not_a_directory`. Every other fault goes through the
 * monitor's shared `stateOfError`, so the storage section and the
 * root-folder list never name one problem twice; the codes are static —
 * never derived from an error message or the path itself.
 */
function reasonOfError(error: unknown): StorageFolderReason {
  if (error instanceof FsGateError) {
    return error.code === 'busy' ? 'unknown' : 'unresponsive';
  }
  if (error instanceof NotADirectoryError) {
    return 'not_a_directory';
  }
  return stateOfError(error);
}

/** Code-point order: the same answer in every process, unlike locale collation. */
function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export function createStorageCollector(deps: StorageCollectorDeps): StorageCollector {
  const probeFolder = deps.probeFolder ?? probeFolderStats;

  async function outcomeFor(path: string): Promise<FolderOutcome> {
    try {
      // The gate gives this folder its turn: one thread at a time, a time
      // limit that includes the wait, and an immediate answer while an
      // overdue check of this path is still pinned (#604). The rejection
      // becomes the reason code below, so the outcome never rejects: a
      // check every reader has given up on cannot surface an unhandled
      // rejection when it finally answers, and a stuck folder is never
      // re-checked while it stays stuck.
      const stats = await deps.gate.run(path, () => probeFolder(path));
      return { ok: true, stats };
    } catch (error) {
      return { ok: false, reason: reasonOfError(error) };
    }
  }

  return {
    async stats(): Promise<SystemStorageDto> {
      const folders = await deps.listRootFolders();
      const outcomes = await Promise.all(
        folders.map(async (folder) => ({ folder, outcome: await outcomeFor(folder.path) })),
      );
      // Group by device: root folders on one filesystem share one entry.
      // The first reading represents the group — statfs answers the same
      // counters for every path on the device.
      const filesystems = new Map<
        number,
        { stats: StorageFolderStats; rootFolders: SystemStorageRootFolderDto[] }
      >();
      const unavailable: SystemStorageUnavailableDto[] = [];
      for (const { folder, outcome } of outcomes) {
        if (!outcome.ok) {
          unavailable.push({
            path: folder.path,
            moduleId: folder.moduleId,
            reason: outcome.reason,
          });
          continue;
        }
        const group = filesystems.get(outcome.stats.dev);
        const ref: SystemStorageRootFolderDto = { path: folder.path, moduleId: folder.moduleId };
        if (group === undefined) {
          filesystems.set(outcome.stats.dev, { stats: outcome.stats, rootFolders: [ref] });
        } else {
          group.rootFolders.push(ref);
        }
      }
      // Deterministic order — folders by path within a filesystem,
      // filesystems by their first folder, the unavailable list by path —
      // so the section does not reshuffle between polls.
      const entries = [...filesystems.values()]
        .map((group) => ({ ...group, rootFolders: [...group.rootFolders].sort(byPath) }))
        .sort((a, b) => byPath(a.rootFolders[0] ?? { path: '' }, b.rootFolders[0] ?? { path: '' }));
      return {
        filesystems: entries.map(({ stats, rootFolders }) => ({
          totalBytes: stats.totalBytes,
          usedBytes: stats.usedBytes,
          availableBytes: stats.availableBytes,
          rootFolders,
        })),
        unavailable: unavailable.sort(byPath),
      };
    },
  };
}
