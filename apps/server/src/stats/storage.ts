import { stat, statfs } from 'node:fs/promises';
import type {
  RootFolderModule,
  StorageFolderReason,
  SystemStorageDto,
  SystemStorageRootFolderDto,
  SystemStorageUnavailableDto,
} from '@mediarr/shared';
import { errnoCode } from '../download-import/fsops.js';

/**
 * The storage collector (M19, issue #513): the disk space behind the
 * configured root folders, measured with statfs over each path. The Docker
 * tier's volume figures (#267) never see bind-mounted media — and the media
 * directory is a bind mount in every deployment — so the filesystem that
 * fills up and stops imports is measured here instead. statfs only: M18's
 * decision against walking root folders and summing file sizes still stands.
 *
 * Checks are bounded and deduplicated per path. A filesystem call on a dead
 * network mount cannot be cancelled and pins a libuv thread until the mount
 * answers, so a path whose check is pending is never re-checked, and a check
 * that outlives its budget answers 'unresponsive' to every reader without
 * starting anything new. Per-folder faults degrade to static reason codes —
 * one bad folder never fails the assembled reading — while a fault in the
 * root-folder listing itself fails the whole reading like every other source
 * (#266).
 */

/** Long enough for a sleeping disk to spin up — the save-time probe's bound (#337). */
const PROBE_TIMEOUT_MS = 15_000;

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

/** An in-flight check: the outcome every waiter shares, and when its budget ends. */
interface InFlightCheck {
  outcome: Promise<FolderOutcome>;
  deadline: number;
}

export interface StorageCollectorDeps {
  /**
   * The configured root folders. The wiring reads them from the database; a
   * fault here fails the whole reading, like any other source (#266) — only
   * per-folder faults degrade.
   */
  listRootFolders: () => Promise<StorageRootFolder[]>;
  /**
   * The filesystem seam: one folder's stat + statfs reading, rejecting with
   * the errno-bearing error. The default measures a real path; the tests
   * inject the answer — or a hang.
   */
  probeFolder?: (path: string) => Promise<StorageFolderStats>;
  /** One check's budget in ms; a check that outlives it answers 'unresponsive'. */
  probeTimeoutMs?: number;
}

export interface StorageCollector {
  /** The storage section's current reading (#513). */
  stats(): Promise<SystemStorageDto>;
}

/**
 * The default seam. stat() answers the device — statfs does not report one —
 * and statfs answers the space, with `df`'s own arithmetic over it: total is
 * the whole filesystem, used the allocated share, and available the `bavail`
 * blocks, the space the server's user can still write. That is what makes the
 * figures agree with `df` inside the container (#513's acceptance). stat()
 * follows symlinks, like the save-time probe: a symlinked media mount is a
 * valid root folder.
 */
async function probeFolderStats(path: string): Promise<StorageFolderStats> {
  const [stats, usage] = await Promise.all([
    stat(path), // eslint-disable-line security/detect-non-literal-fs-filename -- the normalized root-folder path is user configuration; measuring it is the point (issue #513)
    statfs(path),
  ]);
  if (!stats.isDirectory()) {
    // A regular file where the folder was: as far as storage goes the folder
    // is missing. ENOTDIR is what the kernel answers for a path blocked by a
    // non-directory, so the mapping below stays one table.
    throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
  }
  return {
    dev: stats.dev,
    totalBytes: usage.blocks * usage.frsize,
    usedBytes: (usage.blocks - usage.bfree) * usage.frsize,
    availableBytes: usage.bavail * usage.frsize,
  };
}

/**
 * The errno → reason-code table (#513). The codes are static: a reason is
 * never derived from an error message or the path itself.
 *
 * - `missing` — nothing usable at the path (ENOENT), a path blocked by a
 *   non-directory (ENOTDIR — including the regular-file case above), or a
 *   symlink loop (ELOOP).
 * - `unmounted` — the mount is gone or stale (ESTALE, ENODEV): the answers a
 *   dead NFS export and an unplugged device give.
 * - `unreadable` — the server cannot traverse the path (EACCES, EPERM).
 * - `unresponsive` — the collector's own timeout, generated below; never an
 *   errno.
 * - `error` — every other errno (a failing disk's EIO, exhausted resources):
 *   the catch-all that keeps one bad folder from failing the reading.
 */
function reasonForError(error: unknown): StorageFolderReason {
  switch (errnoCode(error)) {
    case 'ENOENT':
    case 'ENOTDIR':
    case 'ELOOP':
      return 'missing';
    case 'ESTALE':
    case 'ENODEV':
      return 'unmounted';
    case 'EACCES':
    case 'EPERM':
      return 'unreadable';
    default:
      return 'error';
  }
}

/** Code-point order: the same answer in every process, unlike locale collation. */
function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

export function createStorageCollector(deps: StorageCollectorDeps): StorageCollector {
  const probeFolder = deps.probeFolder ?? probeFolderStats;
  const timeoutMs = deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
  // Per-path in-flight state, kept across readings on purpose: the pinned
  // thread of a stalled mount is exactly why pending paths are not re-
  // checked. There is no cap on stuck checks the save-time probe has (#337):
  // the path set here is fixed and admin-configured, so the damage is bounded
  // by the root folders themselves, and refusing healthy folders because
  // siblings are stuck would only answer false reasons.
  const inFlight = new Map<string, InFlightCheck>();

  async function outcomeFor(path: string): Promise<FolderOutcome> {
    let check = inFlight.get(path);
    if (check === undefined) {
      // The stored outcome never rejects: a fault becomes its reason code,
      // so a check every waiter has given up on cannot surface an unhandled
      // rejection when it finally answers.
      const outcome = probeFolder(path).then(
        (stats): FolderOutcome => ({ ok: true, stats }),
        (error): FolderOutcome => ({ ok: false, reason: reasonForError(error) }),
      );
      const entry: InFlightCheck = { outcome, deadline: Date.now() + timeoutMs };
      inFlight.set(path, entry);
      // The entry leaves when the check settles, whoever is still waiting.
      // A check that never settles keeps its entry on purpose — that is the
      // dedup — and the identity guard keeps a later entry's safe.
      void outcome.finally(() => {
        if (inFlight.get(path) === entry) {
          inFlight.delete(path);
        }
      });
      check = entry;
    }
    const remaining = check.deadline - Date.now();
    if (remaining <= 0) {
      // The check outlived its budget and is still pinned: answer now rather
      // than make this reader wait out a fresh timeout for it.
      return { ok: false, reason: 'unresponsive' };
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        check.outcome,
        new Promise<FolderOutcome>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false, reason: 'unresponsive' }), remaining);
        }),
      ]);
    } finally {
      clearTimeout(timer);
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