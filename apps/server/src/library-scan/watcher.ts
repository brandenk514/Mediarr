import { watch as watchFs, type FSWatcher } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import type { RootFolderModule } from '@mediarr/shared';
import { errnoCode } from '../download-import/fsops.js';
import type { Logger } from '../lib/logger.js';
import type { FsGate } from '../media-files/fs-gate.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { LibraryScanTrigger } from './jobs.js';
import { isSkippedFolder } from './skip-rules.js';
import type { ScanRootFolder } from './store.js';

/**
 * Watches the media folders for changes and re-scans the folder that changed
 * (issue #647). Every directory of every root folder gets a watch; a change
 * waits until its folder has been quiet for a while, so a file that is still
 * being copied is not read half-finished, and then the folder is scanned —
 * and only that folder, unless a module's rule says its files belong
 * together in a wider one.
 *
 * Watching is best effort and never replaces the schedule (#647): file
 * events are unreliable on NFS, SMB and some Docker hosts, and the schedule
 * is what keeps the library up to date either way. Paths Mediarr itself
 * writes (an import placing files, and later subtitles and tags) are
 * remembered for a while, so they do not start a second scan of the folder
 * they landed in — the import asks for that one itself (#639).
 *
 * Directories are watched as they appear: a folder named by a change gets
 * its own watch at once, so a copy that fills it feeds the debounce, and
 * the scan of the folder above it waits for that quiet — a film copied into
 * a folder that just appeared is not read half-finished (#647). Symlinks to
 * folders are not followed into — a symlinked media mount is a valid root
 * folder (#604), and what is below one is the schedule's to find.
 */

/** How long a folder must be quiet before its scan is queued (#647). */
const QUIET_MS = 5_000;

/** How long a path Mediarr wrote keeps its events out of the watcher. Long
 * enough to outlast an import's placement and the scans it asks for. */
const OWN_WRITE_TTL_MS = 10 * 60 * 1000;

/** One watched directory; the slice of fs.watch the tests swap out. */
export interface DirectoryWatch {
  close(): void;
}

/**
 * A watch factory: `onEvent` for every change named inside `dir` (null when
 * the change cannot be named), `onError` when the watch itself fails.
 */
export type DirectoryWatchFactory = (
  dir: string,
  onEvent: (filename: string | null) => void,
  onError: (error: Error) => void,
) => DirectoryWatch;

/**
 * Maps the folder a change was noticed in to the folder a scan covers
 * (issue #647). A module says what belongs together — an audiobook folder is
 * one book (#406) — by returning that folder for any change inside it. The
 * answer must be the folder itself or one of its parents; anything else,
 * and every module without a rule, keeps the changed folder itself: a season
 * folder is not one unit, its episodes are found one folder at a time.
 */
export type ScanUnitRule = (folder: string) => string;

export interface LibraryFolderWatcherDeps {
  /** The process's gate: the watcher's directory listings go through it (#604). */
  gate: FsGate;
  rootFolders: Pick<RootFolderStore, 'list'>;
  trigger: Pick<LibraryScanTrigger, 'scan' | 'scanFolder'>;
  logger: Pick<Logger, 'warn'>;
  /** Per-module scan-unit rules; absent means the changed folder itself. */
  scanUnits?: Partial<Record<RootFolderModule, ScanUnitRule>>;
  watchDirectory?: DirectoryWatchFactory;
  quietMs?: number;
}

export interface LibraryFolderWatcher {
  /** Turns watching on — reconcile and watch — or off — halt. Idempotent;
   * turning it on retries a watching that ran out of file watchers. */
  setEnabled(enabled: boolean): Promise<void>;
  /** Reconciles the watches with the root-folder list: follows folders added,
   * moved or removed, and retries the ones that could not be watched. A
   * no-op while watching is off or has run out of file watchers. */
  sync(): Promise<void>;
  /** Records a path Mediarr itself wrote: its events stay out of the watcher
   * for a while (#647). */
  noteWrite(path: string): void;
  /** Ends watching and forgets the scans it had not queued yet. For the
   * shutdown. */
  close(): Promise<void>;
}

function join(dir: string, name: string): string {
  return `${dir}/${name}`;
}

function relativeTo(rootPath: string, dir: string): string {
  return dir === rootPath ? '' : dir.slice(rootPath.length + 1);
}

/** The fs.watch the watcher uses unless the tests supply one. */
function systemWatch(
  dir: string,
  onEvent: (filename: string | null) => void,
  onError: (error: Error) => void,
): DirectoryWatch {
  let watcher: FSWatcher;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a configured root folder and the directories found below it
    watcher = watchFs(dir, (_eventType, filename) => {
      // The two-argument overload types the name as text, but a name that
      // is not valid UTF-8 arrives as a Buffer at runtime; reading it as
      // text is the safe direction — a name the watcher cannot read misses
      // its own-write match and still gets scanned (#647).
      const name =
        typeof filename === 'string'
          ? filename
          : ((filename as Buffer | null)?.toString('utf8') ?? null);
      onEvent(name);
    });
  } catch (error) {
    // A folder that went away between being listed and being watched. It is
    // reported the way an error event would, so the caller sees one kind of
    // failure however the watch failed.
    queueMicrotask(() => onError(error instanceof Error ? error : new Error(String(error))));
    return { close: () => undefined };
  }
  watcher.on('error', onError);
  return {
    close: () => {
      watcher.removeAllListeners('error');
      watcher.close();
    },
  };
}

/** Whether a scan-unit rule's answer may stand: the folder itself, or one of
 * its parents — a clean path, so a rule can never send a scan out of the
 * root folder or below the change it answers. */
function isUsableUnit(unit: string, folder: string): boolean {
  if (unit === '') return true;
  if (unit !== folder && !folder.startsWith(`${unit}/`)) return false;
  return unit
    .split('/')
    .every(
      (segment) =>
        segment.length > 0 &&
        segment !== '.' &&
        segment !== '..' &&
        ![...segment].some((char) => (char.codePointAt(0) ?? 0) < 0x20),
    );
}

export function createLibraryFolderWatcher(deps: LibraryFolderWatcherDeps): LibraryFolderWatcher {
  const quietMs = deps.quietMs ?? QUIET_MS;
  const watchDirectory = deps.watchDirectory ?? systemWatch;

  /** The roots being watched, by id; a root leaves it when removed or moved. */
  const roots = new Map<string, ScanRootFolder>();
  /** Bumped per root on every change, so a walk of the old one stops. */
  const generations = new Map<string, number>();
  /** Absolute directory → its watch. */
  const watches = new Map<string, DirectoryWatch>();
  /** Pending scans, by root and unit folder, with the paths collected. */
  const pending = new Map<string, { timer: NodeJS.Timeout; paths: Set<string> }>();
  /** Paths Mediarr wrote, until their expiry (#647). */
  const ownWrites = new Map<string, number>();
  /** Roots whose watching failed; the next sync retries them. */
  const failedRoots = new Set<string>();

  let enabled = false;
  let closed = false;
  /** Set once watching has run out of file watchers; setEnabled retries it. */
  let exhausted = false;
  let exhaustionLogged = false;
  /** Syncs run one after another, the way the root-folder service's writes
   * do, so two of them cannot interleave their reconcile. */
  let syncing: Promise<void> = Promise.resolve();

  function isCurrent(root: ScanRootFolder, generation: number): boolean {
    return roots.get(root.id) === root && (generations.get(root.id) ?? 0) === generation && !closed;
  }

  function isOwnWrite(path: string): boolean {
    const expiry = ownWrites.get(path);
    if (expiry === undefined) return false;
    if (Date.now() >= expiry) {
      ownWrites.delete(path);
      return false;
    }
    return true;
  }

  function noteWrite(path: string): void {
    const now = Date.now();
    for (const [written, expiry] of ownWrites) {
      if (now >= expiry) ownWrites.delete(written);
    }
    ownWrites.set(path, now + OWN_WRITE_TTL_MS);
  }

  function unitOf(moduleId: RootFolderModule, folder: string): string {
    // eslint-disable-next-line security/detect-object-injection -- moduleId is one of the RootFolderModule enum values
    const rule = deps.scanUnits?.[moduleId];
    if (rule === undefined) return folder;
    const unit = rule(folder);
    return isUsableUnit(unit, folder) ? unit : folder;
  }

  function ensureWatch(root: ScanRootFolder, generation: number, dir: string): void {
    if (watches.has(dir) || !isCurrent(root, generation)) return;
    const handle = watchDirectory(
      dir,
      (filename) => onEvent(root, generation, dir, filename),
      (error) => onWatchError(root, dir, error),
    );
    watches.set(dir, handle);
  }

  /** Queues the scan of the folder a change belongs to, once it is quiet. */
  function onEvent(
    root: ScanRootFolder,
    generation: number,
    dir: string,
    filename: string | null,
  ): void {
    if (!enabled || closed || exhausted || !isCurrent(root, generation)) return;
    let full: string | null = null;
    if (filename !== null) {
      full = join(dir, filename);
      // Every named change gets its folder checked at once: a folder that
      // appeared is watched before the first file lands in it, so a copy
      // that is still running feeds the debounce its own quiet (#647) — and
      // the scan of the folder above then waits for that quiet instead of
      // reading the file half-finished. The note keeps an import's own
      // writes out of the scan, never out of the watching.
      void watchNewFolders(root, generation, [full]);
      if (isOwnWrite(full)) return;
    }
    const unit = unitOf(root.moduleId, relativeTo(root.path, dir));
    const key = `${root.id}\u0000${unit}`;
    let entry = pending.get(key);
    if (entry === undefined) {
      entry = { timer: setTimeout(() => void fire(root, generation, unit, key), quietMs), paths: new Set() };
      pending.set(key, entry);
    } else {
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => void fire(root, generation, unit, key), quietMs);
    }
    if (full !== null) entry.paths.add(full);
  }

  /** Whether a unit folder is provably gone: it is not there (ENOENT,
   * ENOTDIR), or there but not a directory. A rename or a removal leaves the
   * gone folder's own watch reporting the change — and the watch above it
   * names the change too, so the scan of that folder covers what the gone
   * folder held; a scan here would find nothing (#647). */
  async function unitGone(root: ScanRootFolder, unit: string): Promise<boolean> {
    try {
      const stats = await deps.gate.run(root.path, () =>
        lstat(join(root.path, unit)), // eslint-disable-line security/detect-non-literal-fs-filename -- a unit folder inside a configured root folder
      );
      return !stats.isDirectory();
    } catch (error) {
      const code = errnoCode(error);
      return code === 'ENOENT' || code === 'ENOTDIR';
    }
  }

  /** Closes the watches of a folder and everything below it: the folder is
   * gone, and the changes that named it are covered by the scan above it
   * (#647). The place it went to is watched by the changes that named that. */
  function dropWatchesUnder(dir: string): void {
    for (const [watched, handle] of watches) {
      if (watched === dir || watched.startsWith(`${dir}/`)) {
        handle.close();
        watches.delete(watched);
      }
    }
  }

  /** Whether a folder below `unit` is still collecting changes (#647): a
   * scan of `unit` would read what is still arriving there, so it waits for
   * the quiet below first and runs after it — the scan of the folder below
   * covers what landed, and this one then covers the rest. The root folder
   * waits for every pending folder below it; a scan is never held by a
   * sibling or an ancestor, so the waits always end. */
  function isDeferred(rootId: string, unit: string): boolean {
    for (const entryKey of pending.keys()) {
      if (!entryKey.startsWith(`${rootId}\u0000`)) continue;
      const below = entryKey.slice(rootId.length + 1);
      if (below === unit) continue; // this entry's own key
      if (unit === '' || below.startsWith(`${unit}/`)) return true;
    }
    return false;
  }

  /** The quiet ended: queue the scan, then watch whatever new folders it
   * brought, so their own changes reach the watcher too. */
  async function fire(
    root: ScanRootFolder,
    generation: number,
    unit: string,
    key: string,
  ): Promise<void> {
    // A folder below this one is still changing: the scan waits for the
    // quiet below, then runs over everything that arrived (#647). The
    // collected paths stay with the entry — they are part of this change.
    if (isDeferred(root.id, unit)) {
      const waiting = pending.get(key);
      if (waiting !== undefined) {
        waiting.timer = setTimeout(() => void fire(root, generation, unit, key), quietMs);
      }
      return;
    }
    const entry = pending.get(key);
    pending.delete(key);
    if (entry === undefined) return;
    // Paths written since the event was collected — an import that placed
    // files while they were arriving — stay out of the scan too: the import
    // asks for that one itself (#647).
    const paths = [...entry.paths].filter((path) => !isOwnWrite(path));
    // An unnamed change is scanned; a named one is scanned unless every path
    // it named was the import's own.
    if (entry.paths.size === 0 || paths.length > 0) {
      if (unit !== '' && (await unitGone(root, unit))) {
        // The folder was renamed away or removed before its quiet ended:
        // the watch above it named the change, and the scan of that folder
        // covers what the gone folder held — a scan here would find nothing,
        // and the stale watches below the gone folder are dropped with it
        // (#647: a rename causes one scan, not one per folder it passed).
        dropWatchesUnder(join(root.path, unit));
      } else {
        try {
          if (unit === '') {
            await deps.trigger.scan(root.id);
          } else {
            await deps.trigger.scanFolder(root.id, unit);
          }
        } catch {
          // The schedule is the safety net; a queue that does not answer costs
          // this change its early scan, never its scan.
          deps.logger.warn(
            { rootFolderId: root.id, folder: unit, code: 'scan_queue_failed' },
            'Change-triggered library scan could not be queued',
          );
        }
      }
    }
    // Every folder among the changes gets a watch of its own — including one
    // the import itself created: the note keeps the import's scan from
    // starting a second one, but the folder must be watched from then on.
    await watchNewFolders(root, generation, [...entry.paths]);
  }

  /** Gives the folders among the changes that are directories a watch of
   * their own (#647): a folder that appeared is watched from then on. */
  async function watchNewFolders(
    root: ScanRootFolder,
    generation: number,
    paths: readonly string[],
  ): Promise<void> {
    for (const path of paths) {
      if (watches.has(path) || !isCurrent(root, generation)) continue;
      try {
        const stats = await deps.gate.run(root.path, () => lstat(path)); // eslint-disable-line security/detect-non-literal-fs-filename -- a path a change was named at, inside a configured root folder
        if (stats.isDirectory()) {
          // The folder's own depth below the root, the way the scan's walk
          // counts it, so the skip rules below it are the scan's (#637).
          const depth = relativeTo(root.path, path).split('/').length;
          await watchTree(root, generation, path, depth);
        }
      } catch (error) {
        const code = errnoCode(error);
        // Gone again before it could be watched: the next change names it
        // again. Anything else is worth one word.
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          deps.logger.warn(
            { rootFolderId: root.id, code: code ?? 'watch_failed' },
            'A changed media folder could not be watched',
          );
        }
      }
    }
  }

  /** Watches `dir` and everything below it, one gate turn per listing. */
  async function watchTree(
    root: ScanRootFolder,
    generation: number,
    dir: string,
    depth: number,
  ): Promise<void> {
    if (!isCurrent(root, generation)) return;
    ensureWatch(root, generation, dir);
    let entries;
    try {
      entries = await deps.gate.run(root.path, () =>
        readdir(dir, { withFileTypes: true }), // eslint-disable-line security/detect-non-literal-fs-filename -- inside a configured root folder
      );
    } catch (error) {
      if (dir === root.path) {
        // The root folder itself could not be listed: the walk failed, and
        // the caller marks the root for the next sync to retry.
        throw error;
      }
      // A folder below it: unreadable now. The root-folder check logs the
      // state, and the schedule covers what the watch would have seen.
      return;
    }
    for (const entry of entries) {
      // Only directories: a symlink is not followed into (see the header),
      // and files get no watch of their own. The skip check carries this
      // folder's own depth, the way the scan's walk does: a folder directly
      // in the root folder is checked at 0, so a series named "Extras" is
      // watched like the scan finds it.
      if (!entry.isDirectory()) continue;
      if (isSkippedFolder(root.moduleId, entry.name, depth)) continue;
      await watchTree(root, generation, join(dir, entry.name), depth + 1);
    }
  }

  function onWatchError(root: ScanRootFolder, dir: string, error: Error): void {
    const handle = watches.get(dir);
    if (handle !== undefined) {
      handle.close();
      watches.delete(dir);
    }
    const code = errnoCode(error);
    if (code === 'ENOSPC' || code === 'EMFILE') {
      // Out of file watchers: stop, and say so once — the schedule keeps
      // running whatever happens here (#647 acceptance).
      halt();
      exhausted = true;
      if (!exhaustionLogged) {
        exhaustionLogged = true;
        deps.logger.warn(
          { rootFolderId: root.id, code: 'file_watchers_exhausted' },
          'Watching the media folders stopped: the system ran out of file watchers. The schedule keeps the library up to date; raise the file-watch limit (fs.inotify.max_user_watches on Linux) and turn watching back on in the settings to try again.',
        );
      }
      return;
    }
    // A watched directory that went away: its parent's scan marks what it
    // held, and the next sync watches whatever replaced it.
    deps.logger.warn(
      { rootFolderId: root.id, code: code ?? 'watch_failed' },
      'Watching a media folder stopped',
    );
  }

  function unwatchRoot(root: ScanRootFolder): void {
    const prefix = `${root.path}/`;
    for (const [dir, handle] of watches) {
      if (dir === root.path || dir.startsWith(prefix)) {
        handle.close();
        watches.delete(dir);
      }
    }
    for (const [key, entry] of pending) {
      if (key.startsWith(`${root.id}\u0000`)) {
        clearTimeout(entry.timer);
        pending.delete(key);
      }
    }
  }

  function halt(): void {
    for (const handle of watches.values()) handle.close();
    watches.clear();
    for (const entry of pending.values()) clearTimeout(entry.timer);
    pending.clear();
    roots.clear();
    failedRoots.clear();
  }

  async function doSync(): Promise<void> {
    if (!enabled || closed || exhausted) return;
    const list = await deps.rootFolders.list();
    const byId = new Map(list.map((root) => [root.id, root]));
    // Folders gone, moved or changed module: stop watching them.
    for (const [id, root] of roots) {
      const now = byId.get(id);
      if (now === undefined || now.path !== root.path || now.moduleId !== root.moduleId) {
        roots.delete(id);
        generations.set(id, (generations.get(id) ?? 0) + 1);
        failedRoots.delete(id);
        unwatchRoot(root);
      }
    }
    // Folders added, moved or changed module — and the ones whose watching
    // failed before: watch them again.
    const walked: Array<Promise<void>> = [];
    for (const root of list) {
      const known = roots.get(root.id);
      const changed =
        known === undefined || known.path !== root.path || known.moduleId !== root.moduleId;
      if (!changed && !failedRoots.has(root.id)) continue;
      roots.set(root.id, root);
      failedRoots.delete(root.id);
      if (changed) generations.set(root.id, (generations.get(root.id) ?? 0) + 1);
      const generation = generations.get(root.id) ?? 0;
      walked.push(
        watchTree(root, generation, root.path, 0).catch((error) => {
          // The folder could not be watched — an unmounted disk, a gate that
          // is full. The next sync retries it; the schedule covers it either
          // way (#647).
          if (!isCurrent(root, generation)) return;
          unwatchRoot(root);
          roots.delete(root.id);
          failedRoots.add(root.id);
          const code = errnoCode(error);
          deps.logger.warn(
            { rootFolderId: root.id, code: code ?? 'watch_failed' },
            'A media folder could not be watched',
          );
        }),
      );
    }
    await Promise.all(walked);
  }

  function queueSync(): Promise<void> {
    const run = syncing.then(() => doSync());
    syncing = run.catch(() => undefined);
    return run;
  }

  return {
    async setEnabled(next: boolean): Promise<void> {
      if (closed) return;
      if (!next) {
        enabled = false;
        halt();
        return;
      }
      // A settings turn-on is the retry after a watching ran out of file
      // watchers (#647).
      exhausted = false;
      enabled = true;
      await queueSync();
    },

    async sync(): Promise<void> {
      await queueSync();
    },

    noteWrite,

    async close(): Promise<void> {
      closed = true;
      enabled = false;
      halt();
    },
  };
}