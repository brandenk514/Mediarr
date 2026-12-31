import type { BigIntStats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import type { LibraryScanCounts, LibraryScanReason, RootFolderState } from '@mediarr/shared';
import { errnoCode } from '../download-import/fsops.js';
import { FsGateError, type FsGate } from '../media-files/fs-gate.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import { escapedPathBytes } from './file-name.js';
import type {
  LibraryFileFacts,
  LibraryFileRow,
  LibraryFileUpdate,
  LibraryScanStore,
  MoveCandidate,
  ScanRootFolder,
} from './store.js';
import { createWalk, ScanAborted, ScanStopped, type FoundFile, type Walk } from './walk.js';

/**
 * Brings `library_files` up to date with what is on the disk (issue #637).
 *
 * The walk and the table come in the same order and are compared side by side.
 * Files that are there are written on the way, in batches that are each
 * complete, so a scan that is cut off leaves nothing to repair. Files that are
 * not there are marked at the end, in one step, once it is certain that the
 * root folder is still the one the scan began with.
 */

/**
 * Up to this many files, and up to this share of the root folder, may be gone
 * at once before an admin has to confirm it.
 */
export const MISSING_WITHOUT_ASKING = 10;
export const MISSING_SHARE_WITHOUT_ASKING = 0.2;

const BATCH_SIZE = 500;

/** With more files of the same name and size than this, none is looked for on the disk. */
const MAX_NAMESAKES = 20;

/** Filesystems keep times to the nanosecond, or only to two seconds (FAT). */
const TIME_PRECISION_MS = 2000;

export interface ScanRequest {
  rootFolderId: string;
  /**
   * Scans only this folder, relative to the root folder. Such a scan does not
   * become the root folder's latest one.
   */
  folder?: string;
  /** How many missing files an admin has confirmed. */
  confirmedMissing?: number;
}

/** The reason of the signal that ends a scan because an admin stopped it (issue #645). */
export const STOPPED_BY_ADMIN = Symbol('stopped by an admin');

export interface ScanProgress {
  checked: number;
  /** How many files the folder had; null when there were none. */
  total: number | null;
}

export interface ScanResult {
  reason: LibraryScanReason | null;
  counts: LibraryScanCounts;
}

export interface ScannerDeps {
  store: LibraryScanStore;
  /** The process's gate and monitor: see fs-gate.ts. */
  gate: FsGate;
  monitor: Pick<RootFolderMonitor, 'check'>;
  now?: () => Date;
}

export interface LibraryScanner {
  /**
   * Null when the root folder does not exist (any more). Throws ScanAborted when
   * `signal` ends the scan, unless its reason is STOPPED_BY_ADMIN: that is a
   * result. Scans must not overlap: the worker runs one at a time.
   */
  scan(
    request: ScanRequest,
    signal: AbortSignal,
    onProgress?: (progress: ScanProgress) => void,
  ): Promise<ScanResult | null>;
}

const STOP_REASONS: Readonly<Record<RootFolderState, LibraryScanReason | null>> = {
  writable: null,
  read_only: null,
  not_found: 'folder_not_found',
  not_a_directory: 'folder_not_a_directory',
  no_permission: 'folder_no_permission',
  unresponsive: 'folder_unresponsive',
  io_error: 'folder_io_error',
  unknown: 'folder_not_checked',
};

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function isSameContent(row: LibraryFileRow, file: FoundFile): boolean {
  return row.size === file.size && row.modifiedAt.getTime() === file.modifiedAt.getTime();
}

/**
 * Whether the file may be the one of the row under another path. A move keeps
 * the modification time. Without it, a new file could take the row of a deleted
 * one and be linked to the wrong title: the parts of DVDs all have the same
 * names and sizes, and a filesystem gives out the inode of a deleted file again.
 */
function mayHaveMoved(row: MoveCandidate, file: FoundFile): boolean {
  return (
    row.size === file.size &&
    Math.abs(row.modifiedAt.getTime() - file.modifiedAt.getTime()) <= TIME_PRECISION_MS
  );
}

/** The same for names that a disk which ignores case cannot tell apart. */
function foldCase(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/**
 * Whether what is at the row's path is the found file itself: a disk that
 * ignores case still finds a renamed file by its old name.
 */
function isRenamedInCase(row: MoveCandidate, file: FoundFile, atOldPath: BigIntStats): boolean {
  return (
    !file.viaLink &&
    row.path !== file.path &&
    foldCase(row.path) === foldCase(file.path) &&
    atOldPath.nlink === 1n &&
    String(atOldPath.ino) === file.inode &&
    String(atOldPath.dev) === file.device
  );
}

/** What a row says once its file was found; `retry` lets an unidentified file be looked at again. */
function factsOf(
  folder: ScanRootFolder,
  file: FoundFile,
  row: LibraryFileRow | null,
  retry: boolean,
): LibraryFileFacts {
  const facts = {
    rootFolderId: folder.id,
    module: folder.moduleId,
    path: file.path,
    size: file.size,
    modifiedAt: file.modifiedAt,
    inode: file.inode,
    device: file.device,
  };
  const isSameModule = row?.module === facts.module;
  // Links made by an identification stay, unless the file now belongs to
  // another module. An admin's choice to ignore stays even then, but not the
  // reason: it would send the file back to a state of the old module (#645).
  if (row !== null && isSameModule && (row.state === 'ignored' || row.state === 'identified')) {
    return { ...facts, state: row.state, reason: row.reason as LibraryFileFacts['reason'] };
  }
  const nameReason = file.validName ? null : 'name_not_utf8';
  if (row?.state === 'ignored') return { ...facts, state: 'ignored', reason: nameReason };
  if (nameReason !== null) return { ...facts, state: 'unidentified', reason: nameReason };
  if (row?.state === 'unidentified' && !retry && isSameModule) {
    return { ...facts, state: row.state, reason: row.reason as LibraryFileFacts['reason'] };
  }
  return { ...facts, state: 'new', reason: null };
}

/** Whether the path, or a folder it is in, could not be read. */
function isUnreadable(walk: Walk, path: string): boolean {
  if (walk.unreadable.size === 0) return false;
  // The root folder itself: its state was fine, but listing it failed.
  if (walk.unreadable.has('')) return true;
  for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
    if (walk.unreadable.has(path.slice(0, end))) return true;
  }
  return false;
}

export function createLibraryScanner({
  store,
  gate,
  monitor,
  now = () => new Date(),
}: ScannerDeps): LibraryScanner {
  /** What is at the path of a row: null when certainly nothing, `unknown` when that is unclear. */
  async function lookUp(
    row: MoveCandidate,
    ownRoot: string,
  ): Promise<BigIntStats | 'unknown' | null> {
    const path = Buffer.from(row.path);
    const bytes = escapedPathBytes(row.path);
    // A name can also hold U+FFFD itself, so an escaped path is looked up both ways.
    const paths = bytes.equals(path) ? [path] : [bytes, path];
    try {
      return await gate.run(row.rootPath, async () => {
        for (const each of paths) {
          try {
            return await lstat(Buffer.concat([Buffer.from(`${row.rootPath}/`), each]), { bigint: true }); // eslint-disable-line security/detect-non-literal-fs-filename -- a stored path in a configured root folder; only its existence and identity are read
          } catch (error) {
            const code = errnoCode(error);
            if (code !== 'ENOENT' && code !== 'ENOTDIR') return 'unknown';
          }
        }
        return null;
      });
    } catch (error) {
      if (!(error instanceof FsGateError)) throw error;
      if (row.rootPath === ownRoot) {
        throw new ScanStopped(error.code === 'busy' ? 'folder_not_checked' : 'folder_unresponsive');
      }
      return 'unknown';
    }
  }

  async function compare(
    folder: ScanRootFolder,
    { folder: within = '', confirmedMissing = 0 }: ScanRequest,
    startedAt: Date,
    counts: LibraryScanCounts,
    signal: AbortSignal,
    onProgress: (progress: ScanProgress) => void,
  ): Promise<void> {
    const walk = createWalk(
      {
        gate,
        checkRoot: async () => STOP_REASONS[(await monitor.check(folder.path)).state],
      },
      { root: folder.path, moduleId: folder.moduleId, folder: within, signal },
    );
    const present = await store.countPresent(folder.id);
    const reportProgress = () =>
      onProgress({ checked: counts.files, total: present === 0 ? null : present });
    reportProgress();
    /** Rows whose file was not found: not marked so far, and marked by an earlier scan. */
    const missing = new Set<string>();
    const stillMissing = new Set<string>();
    /** Rows given to a file that moved, in case the comparison gets to them later. */
    const moved = new Set<string>();
    let found: FoundFile[] = [];
    let updates: LibraryFileUpdate[] = [];

    async function writeUpdates(): Promise<void> {
      await store.update(updates, startedAt);
      updates = [];
    }

    /** Files without a row: those that moved get their old one, the others a new one. */
    async function writeFound(): Promise<void> {
      if (found.length === 0) return;
      // Rows that already have their new facts must not look like moved files.
      await writeUpdates();
      const candidates = await store.moveCandidates({
        rootFolderId: folder.id,
        module: folder.moduleId,
        inodes: found.map(({ inode }) => inode),
        // Empty files are all alike.
        names: found
          .filter(({ size }) => size > 0)
          .map(({ size, path }) => ({ size, name: nameOf(path) })),
        before: startedAt,
      });
      const byInode = new Map<string, MoveCandidate[]>();
      const byName = new Map<string, MoveCandidate[]>();
      const add = (map: Map<string, MoveCandidate[]>, key: string, row: MoveCandidate) => {
        const rows = map.get(key);
        if (rows === undefined) map.set(key, [row]);
        else rows.push(row);
      };
      for (const row of candidates) {
        // The size belongs to it: filesystems give the inode of a deleted file
        // to the next new one.
        add(byInode, `${row.device}:${row.inode}:${row.size}`, row);
        // Only within the root folder: another one may just not be mounted.
        if (row.rootFolderId === folder.id) add(byName, `${row.size}:${nameOf(row.path)}`, row);
      }

      const atOldPath = new Map<string, BigIntStats | 'unknown' | null>();
      async function claim(file: FoundFile, rows: MoveCandidate[] = [], mustBeOnly: boolean) {
        if (mustBeOnly && rows.length > MAX_NAMESAKES) return undefined;
        const free: MoveCandidate[] = [];
        for (const row of rows) {
          if (moved.has(row.id) || !mayHaveMoved(row, file)) continue;
          let there = atOldPath.get(row.id);
          if (there === undefined) {
            there = await lookUp(row, folder.path);
            atOldPath.set(row.id, there);
          }
          if (there === 'unknown') continue;
          if (there === null || isRenamedInCase(row, file, there)) free.push(row);
        }
        return mustBeOnly && free.length > 1 ? undefined : free[0];
      }

      const moves: LibraryFileUpdate[] = [];
      const added: LibraryFileFacts[] = [];
      for (const file of found) {
        const row =
          (await claim(file, byInode.get(`${file.device}:${file.inode}:${file.size}`), false)) ??
          (await claim(file, byName.get(`${file.size}:${nameOf(file.path)}`), true));
        if (row === undefined) {
          added.push(factsOf(folder, file, null, false));
          continue;
        }
        moved.add(row.id);
        missing.delete(row.id);
        stillMissing.delete(row.id);
        moves.push({ id: row.id, readState: row.state, ...factsOf(folder, file, row, true) });
      }
      found = [];
      await store.update(moves, startedAt);
      counts.moved += moves.length;
      counts.added += await store.insert(added, startedAt);
    }

    function compareFile(row: LibraryFileRow, file: FoundFile): void {
      const changed = !isSameContent(row, file);
      const restored = row.missingSince !== null;
      if (changed) counts.changed += 1;
      if (restored) counts.restored += 1;
      if (
        changed ||
        restored ||
        row.inode !== file.inode ||
        row.device !== file.device ||
        row.module !== folder.moduleId
      ) {
        updates.push({ id: row.id, readState: row.state, ...factsOf(folder, file, row, changed) });
      }
    }

    function notFound(row: LibraryFileRow): void {
      if (moved.has(row.id) || isUnreadable(walk, row.path)) return;
      if (row.missingSince === null) missing.add(row.id);
      else if (row.goneAt === null) stillMissing.add(row.id);
    }

    const rows = store.files(folder.id, within)[Symbol.asyncIterator]();
    let row = await rows.next();
    for await (const file of walk.files()) {
      counts.files += 1;
      reportProgress();
      const path = Buffer.from(file.path);
      let order = -1;
      while (row.done !== true) {
        order = Buffer.compare(Buffer.from(row.value.path), path);
        if (order >= 0) break;
        notFound(row.value);
        row = await rows.next();
      }
      if (row.done !== true && order === 0) {
        compareFile(row.value, file);
        row = await rows.next();
        if (updates.length >= BATCH_SIZE) await writeUpdates();
      } else {
        found.push(file);
        if (found.length >= BATCH_SIZE) await writeFound();
      }
    }
    for (; row.done !== true; row = await rows.next()) notFound(row.value);
    await writeFound();
    await writeUpdates();

    counts.unreadable = walk.unreadable.size + walk.tooLong;
    await walk.verifyRoot();
    if (signal.aborted) throw new ScanAborted();
    counts.missing = missing.size;
    if (missing.size > confirmedMissing) {
      const isEmpty = within === '' ? counts.files === 0 : !walk.rootHasEntries;
      if (isEmpty) throw new ScanStopped('folder_empty');
      if (missing.size > Math.max(MISSING_WITHOUT_ASKING, present * MISSING_SHARE_WITHOUT_ASKING)) {
        throw new ScanStopped('many_missing');
      }
    }
    const marked = await store.mark({
      rootFolder: folder,
      missing: [...missing],
      gone: [...stillMissing],
      startedAt,
    });
    if (!marked) throw new ScanStopped('folder_changed');
  }

  return {
    async scan(request, signal, onProgress = () => {}) {
      const folder = await store.rootFolder(request.rootFolderId);
      if (folder === null) return null;
      const isWhole = (request.folder ?? '') === '';
      const startedAt = now();
      const counts: LibraryScanCounts = {
        files: 0,
        added: 0,
        changed: 0,
        moved: 0,
        restored: 0,
        missing: 0,
        unreadable: 0,
      };
      const finish = async (reason: LibraryScanReason | null) => {
        // Only these two say how many files an admin can confirm.
        if (reason !== null && reason !== 'folder_empty' && reason !== 'many_missing') {
          counts.missing = 0;
        }
        if (isWhole) await store.finish(folder.id, { finishedAt: now(), reason, counts });
        return { reason, counts };
      };
      try {
        if (isWhole) await store.begin(folder.id, startedAt);
        await compare(folder, request, startedAt, counts, signal, onProgress);
        return await finish(null);
      } catch (error) {
        const isStopped = error instanceof ScanAborted && signal.reason === STOPPED_BY_ADMIN;
        // `running` stays, which starts it again with the server.
        if (error instanceof ScanAborted && !isStopped) throw error;
        // Removed while it was scanned, and its rows with it.
        if ((await store.rootFolder(folder.id)) === null) return null;
        if (isStopped) return finish('stopped_by_admin');
        if (error instanceof ScanStopped) return finish(error.code);
        await finish('internal_error');
        throw error;
      }
    },
  };
}
