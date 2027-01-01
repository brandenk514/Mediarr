import { watch as watchFs, type FSWatcher, type Stats } from 'node:fs';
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
 * together in a wider one. A watch belongs to the folder that is there now:
 * a folder deleted and made again, a disk mounted again at the same path,
 * get the watch of the folder that is there, never the one of the folder
 * that is gone.
 *
 * Watching is best effort and never replaces the schedule (#647): file
 * events are unreliable on NFS, SMB and some Docker hosts, and the schedule
 * is what keeps the library up to date either way. Paths Mediarr itself
 * writes (an import placing files, and later subtitles and tags) are
 * remembered for a while, so they do not start a second scan of the folder
 * they landed in — the import asks for that one itself (#639). The memory
 * is of the import's own write, not of the path: a change that is gone or
 * that stopped looking like the import's work is a real change (#647
 * review).
 *
 * Directories are watched as they appear: a folder named by a change gets
 * its own watch at once, so a copy that fills it feeds the debounce, and
 * the scan of the folder above it waits for that quiet — a film copied into
 * a folder that just appeared is not read half-finished (#647). The check
 * of a named change is one per path until the folder is quiet: a copy names
 * the same file thousands of times, and one lstat per window is enough
 * (#647 review). Symlinks to folders are not followed into — a symlinked
 * media mount is a valid root folder (#604), and what is below one is the
 * schedule's to find.
 *
 * On macOS a new watch misses what changes in its first moments, so a folder
 * that just got one is listed once more a little later (see `watchesStartLate`).
 * Opening or closing any watch there also loses changes on their way to all the
 * others, so a root folder gets one watch for its whole tree, and a folder that
 * appears or goes opens and closes none (see `watchesWholeTree`).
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
 * the change cannot be named), `onError` when the watch itself fails. With
 * `wholeTree` the changes in the folders below count too, named by their path
 * from `dir`.
 */
export type DirectoryWatchFactory = (
  dir: string,
  onEvent: (filename: string | null) => void,
  onError: (error: Error) => void,
  wholeTree?: boolean,
) => DirectoryWatch;

/**
 * Maps the folder a change was noticed in to the folder a scan covers
 * (issue #647). A module says what belongs together — an audiobook folder is
 * one book (#406) — by returning that folder for any change inside it. The
 * answer must be the folder itself or one of its parents; anything else,
 * and every module without a rule, keeps the changed folder itself: a season
 * folder is not one unit, its episodes are found one folder at a time.
 *
 * Audiobooks passes the first rule (#406): a change below a disc folder
 * scans the book the discs are part of.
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
  /**
   * Whether a watch may start only after `watchDirectory` returned, so that
   * the first changes are lost. True for fs.watch on macOS: libuv starts its
   * FSEvents stream on another thread, from "now", and does not say when it
   * runs. Linux and Windows watch from the moment the call returns.
   */
  watchesStartLate?: boolean;
  /**
   * Whether one watch on the root folder reports its whole tree, instead of
   * one watch per folder. True for fs.watch on macOS: libuv puts all watches
   * of the process on one FSEvents stream and starts that again, from "now",
   * whenever one is opened or closed. With a watch per folder, every folder
   * that appeared or went cost changes in folders watched long before. Only a
   * root folder added, removed or mounted again still does that; the schedule
   * covers it.
   */
  watchesWholeTree?: boolean;
  quietMs?: number;
}

export interface LibraryFolderWatcher {
  /** Turns watching on — reconcile and watch — or off — halt. Idempotent;
   * turning it on retries a watching that ran out of file watchers. */
  setEnabled(enabled: boolean): Promise<void>;
  /** Reconciles the watches with the root-folder list: follows folders added,
   * moved, removed or replaced under a path, and retries the ones that could
   * not be watched. A no-op while watching is off or has run out of file
   * watchers. */
  sync(): Promise<void>;
  /** Records a path Mediarr itself wrote, with the state it has: its events
   * stay out of the watcher while they still look like the import's own
   * write (#647). A note taken before a write must be awaited before the
   * write starts: it resolves once the state is read, and a write that
   * overtakes the reading is taken for what was there before. Never
   * rejects. */
  noteWrite(path: string): Promise<void>;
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

/** The name a path's last segment carries — a folder's own name in the
 * change that names the folder itself (#647 review). */
function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The fs.watch the watcher uses unless the tests supply one. */
function systemWatch(
  dir: string,
  onEvent: (filename: string | null) => void,
  onError: (error: Error) => void,
  wholeTree = false,
): DirectoryWatch {
  let watcher: FSWatcher;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a configured root folder and the directories found below it
    watcher = watchFs(dir, { recursive: wholeTree }, (_eventType, filename) => {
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

/** The identity of a folder: its device and inode — the watch belongs to
 * the folder that is there now, so a folder deleted and made again gets the
 * watch of the folder that is there, not of the one that is gone (#647
 * review). */
function identityOf(stats: Stats): string {
  return `${stats.dev}:${stats.ino}`;
}

/** The handle of a folder that the watch of its root folder covers. */
const COVERED_BY_ROOT: DirectoryWatch = { close: () => undefined };

/** One watched directory: the fs.watch handle, and the identity of the
 * folder the watch was taken on. */
interface WatchRecord {
  handle: DirectoryWatch;
  identity: string;
}

/** What the import wrote to a path: the state the path had when the note
 * was taken, and how long the note keeps (#647). A note taken before the
 * write — the partial copy name, a folder still to be created — carries no
 * state: the write it names is what the import is doing, and its events
 * stay out of the scans until the path is next seen. */
interface OwnWriteNote {
  expires: number;
  size?: number;
  mtimeMs?: number;
  isDirectory?: boolean;
}

/** A scan that waits for quiet, with the paths its changes named. */
interface PendingScan {
  timer: NodeJS.Timeout;
  paths: Set<string>;
}

/** Per root: the change paths found not to be directories, checked once
 * until the folder is quiet (#647 review — one 3 GB copy made about 22,000
 * lstat calls through the gate), and the checks running right now, so an
 * event storm for one path queues one check, not thousands. */
interface PathCheckState {
  done: Set<string>;
  running: Set<string>;
}

/** Per root: the folders whose new watch may have started late, each with the
 * names that were listed when it got its watch and the names that a change
 * brought since, and the timer of the second listing. */
interface LateWatches {
  timer?: NodeJS.Timeout;
  folders: Map<string, { listed: ReadonlySet<string>; named: Set<string> }>;
}

export function createLibraryFolderWatcher(deps: LibraryFolderWatcherDeps): LibraryFolderWatcher {
  const quietMs = deps.quietMs ?? QUIET_MS;
  const watchDirectory = deps.watchDirectory ?? systemWatch;
  const onFsEvents = deps.watchDirectory === undefined && process.platform === 'darwin';
  const watchesStartLate = deps.watchesStartLate ?? onFsEvents;
  const watchesWholeTree = deps.watchesWholeTree ?? onFsEvents;

  /** The roots being watched, by id; a root leaves it when removed or moved. */
  const roots = new Map<string, ScanRootFolder>();
  /** Bumped per root on every change, so a walk of the old one stops. */
  const generations = new Map<string, number>();
  /** Absolute directory → its watch, with the identity of the folder
   * (#647 review). */
  const watches = new Map<string, WatchRecord>();
  /** Pending scans, by root and unit folder, with the paths collected. */
  const pending = new Map<string, PendingScan>();
  /** Paths Mediarr wrote, with the state they had and how long the note
   * keeps (#647). */
  const ownWrites = new Map<string, OwnWriteNote>();
  /** Per root id, the change-path checks of the current quiet window
   * (#647 review). */
  const pathChecks = new Map<string, PathCheckState>();
  /** Per root id, the folders to list once more. */
  const lateWatches = new Map<string, LateWatches>();
  /** Roots whose watching failed; the next sync retries them. */
  const failedRoots = new Set<string>();
  /** Dirs whose watch is being taken again after a change named the folder
   * itself (#647 review): one re-take per folder at a time, so the several
   * events one deletion makes do not each close and re-open the watch. */
  const selfRetakes = new Set<string>();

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

  function hasPendingFor(rootId: string): boolean {
    for (const key of pending.keys()) {
      if (key.startsWith(`${rootId}\u0000`)) return true;
    }
    return false;
  }

  function clearPathChecks(rootId: string): void {
    pathChecks.delete(rootId);
  }

  async function noteWrite(path: string): Promise<void> {
    const now = Date.now();
    for (const [written, note] of ownWrites) {
      if (now >= note.expires) ownWrites.delete(written);
    }
    const note: OwnWriteNote = { expires: now + OWN_WRITE_TTL_MS };
    ownWrites.set(path, note);
    // The state the path has right now is the import's own write, kept with
    // the path: a change that stopped looking like it is a real change
    // (#647 review). The note can come before the write — the partial copy
    // name, a folder still to be created — and then the capture finds
    // nothing and stays empty, which reads as the import's own until the
    // path is next seen. That holds only while the write waits for the
    // capture: a write that overtakes it leaves its own first state in the
    // note, and the import's next change then reads as a real one. The
    // lstat rides the import's own disk activity: the import's fs ops are
    // not gated either, and the disk answered them a moment ago.
    let stats: Stats;
    try {
      stats = await lstat(path); // eslint-disable-line security/detect-non-literal-fs-filename -- an import path, under a root folder the import writes to
    } catch {
      return;
    }
    // A re-note while the capture ran owns the path now.
    if (ownWrites.get(path) !== note) return;
    note.size = stats.size;
    note.mtimeMs = stats.mtimeMs;
    note.isDirectory = stats.isDirectory();
  }

  /** Whether a collected change is the import's own write (#647 review):
   * only the import's own change stays out. A path the note recorded and
   * that is now gone is a real change — the film the import placed is
   * deleted — and so is one that no longer looks like what the import
   * wrote. A note taken before the write (the path did not exist yet) reads
   * as the import's own: the partial copy's rename-away is the import's own
   * change, and a folder the import was told to expect is captured from now
   * on, so a change to it after that is real. */
  async function isOwnWrite(root: ScanRootFolder, path: string): Promise<boolean> {
    const note = ownWrites.get(path);
    if (note === undefined) return false;
    if (Date.now() >= note.expires) {
      ownWrites.delete(path);
      return false;
    }
    let stats: Stats;
    try {
      stats = await deps.gate.run(root.path, () =>
        lstat(path), // eslint-disable-line security/detect-non-literal-fs-filename -- a path a change was named at, inside a configured root folder
      );
    } catch (error) {
      const code = errnoCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        // Gone: a note that never captured was renamed away by the import
        // itself (the copy's partial name); one that captured is the real
        // change — the path the import wrote is gone.
        return note.size === undefined;
      }
      // The gate refused, or the drive did not answer: the change stays
      // in — a scan of a folder that did not change costs a read, and
      // missing a real one costs the library (#647).
      return false;
    }
    if (note.size === undefined) {
      if (stats.isDirectory()) {
        // The folder the note was taken for is there: its state from now
        // on is compared, and a change to it is a real change.
        note.size = stats.size;
        note.mtimeMs = stats.mtimeMs;
        note.isDirectory = true;
      }
      return true;
    }
    return (
      stats.isDirectory() === note.isDirectory &&
      stats.size === note.size &&
      stats.mtimeMs === note.mtimeMs
    );
  }

  function unitOf(moduleId: RootFolderModule, folder: string): string {
    // eslint-disable-next-line security/detect-object-injection -- moduleId is one of the RootFolderModule enum values
    const rule = deps.scanUnits?.[moduleId];
    if (rule === undefined) return folder;
    const unit = rule(folder);
    return isUsableUnit(unit, folder) ? unit : folder;
  }

  /** Queues one scan; a queue that does not answer costs this change its
   * early scan, never its scan — the schedule is the safety net (#647). */
  async function queueScan(root: ScanRootFolder, unit: string): Promise<void> {
    try {
      if (unit === '') {
        await deps.trigger.scan(root.id);
      } else {
        await deps.trigger.scanFolder(root.id, unit);
      }
    } catch {
      deps.logger.warn(
        { rootFolderId: root.id, folder: unit, code: 'scan_queue_failed' },
        'Change-triggered library scan could not be queued',
      );
    }
  }

  /** Watches the folder that is there now; false when it was watched already. */
  function ensureWatch(
    root: ScanRootFolder,
    generation: number,
    dir: string,
    identity: string,
  ): boolean {
    if (!isCurrent(root, generation)) return false;
    const existing = watches.get(dir);
    if (existing !== undefined) {
      if (existing.identity === identity) return false;
      // The folder was replaced — deleted and made again, the way a film is
      // put back: the watch belonged to the folder that is gone, and the
      // changes that named it would never reach the new one (#647 review).
      existing.handle.close();
      watches.delete(dir);
    }
    const handle =
      watchesWholeTree && dir !== root.path
        ? COVERED_BY_ROOT
        : watchDirectory(
            dir,
            watchesWholeTree
              ? (path) => onTreeEvent(root, generation, path)
              : (filename) => onEvent(root, generation, dir, filename),
            (error) => onWatchError(root, dir, error),
            watchesWholeTree,
          );
    watches.set(dir, { handle, identity });
    return true;
  }

  /** Hands a change anywhere below a root folder to the folder it is in. One
   * in a folder that is not watched is dropped: the scan skips that folder, or
   * it just appeared, and then its own scan is still to come. */
  function onTreeEvent(root: ScanRootFolder, generation: number, path: string | null): void {
    const slash = path?.lastIndexOf('/') ?? -1;
    if (path === null || slash === -1) {
      onEvent(root, generation, root.path, path);
      return;
    }
    const dir = join(root.path, path.slice(0, slash));
    if (watches.has(dir)) onEvent(root, generation, dir, path.slice(slash + 1));
  }

  /** Queues the scan of the folder a change belongs to, once it is quiet. */
  function onEvent(
    root: ScanRootFolder,
    generation: number,
    dir: string,
    filename: string | null,
  ): void {
    if (!enabled || closed || exhausted || !isCurrent(root, generation)) return;
    if (filename !== null) {
      lateWatches.get(root.id)?.folders.get(dir)?.named.add(filename);
      const full = join(dir, filename);
      // A change that names the watched folder itself is the folder's own
      // deletion, rename or making-again — the watch belongs to the folder
      // that is there now, and a folder made again can keep the device and
      // inode of the one that is gone, which is invisible to the identity
      // the reconcile compares. Linux reports the deletion of a watched
      // directory this way, while the watch is still alive to report it
      // (#647 review). The watch is taken again on the folder that is there
      // now; a child of the same name is told apart by its being there. A
      // watch for a whole tree names a folder below the root by its path, so
      // there the name is always a child's.
      if (filename === baseName(dir) && (!watchesWholeTree || dir === root.path)) {
        retakeFolderWatch(root, generation, dir, full);
      }
      // Every named change gets its folder checked at once: a folder that
      // appeared is watched before the first file lands in it, so a copy
      // that is still running feeds the debounce its own quiet (#647) — and
      // the scan of the folder above then waits for that quiet instead of
      // reading the file half-finished. The check is one per path until the
      // folder is quiet: a copy names the same file thousands of times
      // (#647 review). The import's own writes stay out of the scans at the
      // quiet's end — the note keeps them out of the watching never.
      checkChangedPath(root, generation, full);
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
    if (filename !== null) entry.paths.add(join(dir, filename));
  }

  /** Runs the folder check of one named change once per path until the
   * folder is quiet (#647 review): a check running stands in for itself
   * against the event storm a copy makes, and a path found not to be a
   * directory is not checked again until the window ends. */
  function checkChangedPath(root: ScanRootFolder, generation: number, path: string): void {
    let state = pathChecks.get(root.id);
    if (state === undefined) {
      state = { done: new Set(), running: new Set() };
      pathChecks.set(root.id, state);
    }
    if (state.done.has(path) || state.running.has(path)) return;
    const running = state.running;
    running.add(path);
    void watchNewFolders(root, generation, [path])
      .catch(() => undefined)
      .finally(() => running.delete(path));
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
    for (const [watched, record] of watches) {
      if (watched === dir || watched.startsWith(`${dir}/`)) {
        record.handle.close();
        watches.delete(watched);
      }
    }
  }

  /** Whether a unit folder is still collecting changes (#647): a scan of
   * `unit` would read what is still arriving there, so it waits for the
   * quiet below first and runs after it — the scan of the folder below
   * covers what landed, and this one then covers the rest. The scan of the
   * whole root folder waits for every pending folder below it, but a new
   * folder it named does not (see `queueQuietFolders`); a scan is never held
   * by a sibling or an ancestor, so the waits always end. */
  function isDeferred(rootId: string, unit: string): boolean {
    for (const entryKey of pending.keys()) {
      if (!entryKey.startsWith(`${rootId}\u0000`)) continue;
      const below = entryKey.slice(rootId.length + 1);
      if (below === unit) continue; // this entry's own key
      if (unit === '' || below.startsWith(`${unit}/`)) return true;
    }
    return false;
  }

  /** Whether a unit folder, or a folder below it, is still collecting changes. */
  function isChanging(rootId: string, unit: string): boolean {
    return pending.has(`${rootId}\u0000${unit}`) || isDeferred(rootId, unit);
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
      if (waiting === undefined) return;
      const timer = waiting.timer;
      if (unit === '') await queueQuietFolders(root, key, waiting);
      // A change that came meanwhile has started the wait again.
      if (pending.get(key) === waiting && waiting.timer === timer) {
        waiting.timer = setTimeout(() => void fire(root, generation, unit, key), quietMs);
      }
      return;
    }
    const entry = pending.get(key);
    pending.delete(key);
    if (entry === undefined) return;
    // Paths written since the event was collected — an import that placed
    // files while they were arriving — stay out of the scan too: the import
    // asks for that one itself (#647). A note is verified against what the
    // import wrote: a path that is gone, or that stopped looking like the
    // import's write, is a real change (#647 review).
    const paths: string[] = [];
    for (const path of entry.paths) {
      if (!(await isOwnWrite(root, path))) paths.push(path);
    }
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
      } else if (unit === '') {
        await queueRootChanges(root, paths);
      } else {
        await queueScan(root, unit);
      }
    }
    // Every folder among the changes gets a watch of its own — including one
    // the import itself created: the note keeps the import's scan from
    // starting a second one, but the folder must be watched from then on.
    await watchNewFolders(root, generation, [...entry.paths]);
    // The quiet window ended: the next change starts a fresh one, and its
    // paths are checked once again (#647 review — the check budget is per
    // window, one per path).
    if (!hasPendingFor(root.id)) clearPathChecks(root.id);
  }

  /** Queues the scans of the new folders that are quiet themselves, while the
   * root folder's own scan waits for a copy elsewhere. A film whose file was
   * there before its folder got a watch — a hard link, a move — has no other
   * change that names it, and would wait for that copy too. What needs the
   * scan of the whole root folder, and what is still changing, stays. */
  async function queueQuietFolders(
    root: ScanRootFolder,
    key: string,
    entry: PendingScan,
  ): Promise<void> {
    const timer = entry.timer;
    for (const path of [...entry.paths]) {
      const checks = pathChecks.get(root.id);
      // Known to be a file, or its folders are still getting their watches.
      if (checks?.done.has(path) || checks?.running.has(path)) continue;
      const unit = unitOf(root.moduleId, relativeTo(root.path, path));
      if (unit === '' || isChanging(root.id, unit)) continue;
      let stats: Stats;
      try {
        stats = await deps.gate.run(root.path, () =>
          lstat(path), // eslint-disable-line security/detect-non-literal-fs-filename -- a path a change was named at, inside a configured root folder
        );
      } catch {
        // Gone or unreadable: the root folder's scan covers what it held.
        continue;
      }
      // Without a watch on the folder that is there now, nothing says that it
      // is quiet.
      if (!stats.isDirectory() || watches.get(path)?.identity !== identityOf(stats)) continue;
      const own = await isOwnWrite(root, path);
      // The root folder changed while the drive answered: its next quiet
      // looks again.
      if (pending.get(key) !== entry || entry.timer !== timer) return;
      if (isChanging(root.id, unit)) continue;
      entry.paths.delete(path);
      if (entry.paths.size === 0) {
        // Nothing is left to wait for; an entry without paths would read as
        // an unnamed change.
        pending.delete(key);
        if (!hasPendingFor(root.id)) clearPathChecks(root.id);
      }
      if (!own) await queueScan(root, unit);
    }
  }

  /** Queues the scans a change at the root folder adds up to (#647 review):
   * only the folder that changed is scanned. A named folder is scanned
   * itself — a new film does not read the whole root folder, and titles do
   * not wait for each other — while a file or a gone folder is the root
   * folder's own change: its scan is the one that covers it, and a series
   * renamed away ends with nothing missing. */
  async function queueRootChanges(root: ScanRootFolder, paths: readonly string[]): Promise<void> {
    if (paths.length === 0) {
      // An unnamed change is the root folder's own.
      await queueScan(root, '');
      return;
    }
    let scanRoot = false;
    const folders = new Set<string>();
    for (const path of paths) {
      let stats: Stats;
      try {
        stats = await deps.gate.run(root.path, () =>
          lstat(path), // eslint-disable-line security/detect-non-literal-fs-filename -- a path a change was named at, inside a configured root folder
        );
      } catch {
        // Gone or unreadable: the root folder's scan covers what it held.
        scanRoot = true;
        continue;
      }
      if (!stats.isDirectory()) {
        scanRoot = true;
        continue;
      }
      const unit = unitOf(root.moduleId, relativeTo(root.path, path));
      if (unit === '') scanRoot = true;
      else folders.add(unit);
    }
    for (const unit of folders) {
      await queueScan(root, unit);
    }
    if (scanRoot) await queueScan(root, '');
  }

  /** Gives the folders among the changes a watch of their own (#647): a
   * folder that appeared is watched from then on, and a folder that was
   * replaced — deleted and made again, the way a film is put back — gets
   * its watch from the folder that is there now (#647 review): the old watch
   * belonged to the folder that is gone, and the changes that named it would
   * never reach the new one. */
  async function watchNewFolders(
    root: ScanRootFolder,
    generation: number,
    paths: readonly string[],
  ): Promise<void> {
    for (const path of paths) {
      if (!isCurrent(root, generation)) continue;
      const before = watches.get(path);
      let stats: Stats;
      try {
        stats = await deps.gate.run(root.path, () => lstat(path)); // eslint-disable-line security/detect-non-literal-fs-filename -- a path a change was named at, inside a configured root folder
      } catch (error) {
        const code = errnoCode(error);
        // Gone again before it could be watched: the next change names it
        // again. Anything else is worth one word.
        if (code !== 'ENOENT' && code !== 'ENOTDIR') {
          deps.logger.warn(
            { rootFolderId: root.id, code: code ?? 'watch_failed' },
            'A changed media folder could not be watched',
          );
        } else if (before !== undefined && watches.get(path) === before) {
          // A watched folder went: nothing below it is watched any more.
          dropWatchesUnder(path);
        }
        continue;
      }
      const existing = watches.get(path);
      if (stats.isDirectory()) {
        if (existing !== undefined) {
          if (existing.identity !== identityOf(stats)) {
            // The folder that is there now is not the one watched (#647
            // review): the watch is replaced by the folder's own.
            existing.handle.close();
            watches.delete(path);
          } else if (!watchesWholeTree) {
            continue;
          }
          // Under a watch for the whole tree the folder may have been away
          // under another name, and hold folders now that are not watched.
        }
        // The folder's own depth below the root, the way the scan's walk
        // counts it, so the skip rules below it are the scan's (#637).
        const depth = relativeTo(root.path, path).split('/').length;
        await watchTree(root, generation, path, depth, identityOf(stats));
        continue;
      }
      // Not a directory: no watch of its own — and no check again until the
      // folder is quiet (#647 review). A file where a folder was watched
      // leaves the old watch to the next change that names the path.
      if (existing !== undefined) {
        existing.handle.close();
        watches.delete(path);
      }
      pathChecks.get(root.id)?.done.add(path);
    }
  }

  /** Takes the watch of a folder again after a change named the folder
   * itself: the watch that was running belongs to the folder that is gone
   * (#647 review). A folder deleted and made again can keep the device and
   * inode of the one that is gone — on Linux the made-again folder often
   * does — and then the identity the reconcile compares says the watch is
   * fine while the watch stopped with the folder that is gone. The event is
   * the sign: it arrives while the watch is still alive to report it. The
   * watch is dropped and taken again on the folder that is there now; a
   * folder that is gone is left to the next reconcile and the changes that
   * name it. One re-take runs per folder at a time: the events one deletion
   * makes do not each close and re-open the watch. */
  function retakeFolderWatch(
    root: ScanRootFolder,
    generation: number,
    dir: string,
    namedPath: string,
  ): void {
    if (selfRetakes.has(dir)) return;
    selfRetakes.add(dir);
    void (async () => {
      try {
        if (!isCurrent(root, generation)) return;
        // A child carrying the folder's own name is told apart by its
        // being there: the event is the child's change, and the folder
        // itself stands.
        try {
          await deps.gate.run(root.path, () =>
            lstat(namedPath), // eslint-disable-line security/detect-non-literal-fs-filename -- a path a change was named at, inside a configured root folder
          );
          return;
        } catch {
          // The named path is not a child of the folder: the event named
          // the folder itself.
        }
        if (!isCurrent(root, generation)) return;
        let stats: Stats;
        try {
          stats = await deps.gate.run(root.path, () =>
            lstat(dir), // eslint-disable-line security/detect-non-literal-fs-filename -- a configured root folder or a directory found below it
          );
        } catch {
          // Gone before the re-take, or the drive did not answer: the
          // watch belonged to the folder that changed either way, and it
          // stops — the next reconcile and the changes that name the
          // folder take the folder that is there again (#647 review).
          if (isCurrent(root, generation)) dropWatchesUnder(dir);
          return;
        }
        // A reconcile that ran while the drive answered has taken the watch
        // of the folder that is there now: closing that one would leave the
        // folder without any.
        if (!isCurrent(root, generation)) return;
        // The watch that belonged to the folder that is gone stops here,
        // and the folder that is there now gets one of its own (#647
        // review): the one below it with it, whatever it is now.
        dropWatchesUnder(dir);
        if (!stats.isDirectory()) return;
        const relative = relativeTo(root.path, dir);
        const depth = relative === '' ? 0 : relative.split('/').length;
        try {
          await watchTree(root, generation, dir, depth, identityOf(stats));
        } catch {
          // The folder went away while it was being taken again: it is
          // dropped, and the next reconcile retries it.
        }
      } finally {
        selfRetakes.delete(dir);
      }
    })();
  }

  /** Watches `dir` and everything below it, one gate turn per listing. The
   * identity is the folder's device and inode, taken with the listing when
   * it is not known yet: the watch belongs to the folder that is there now
   * (#647 review). */
  async function watchTree(
    root: ScanRootFolder,
    generation: number,
    dir: string,
    depth: number,
    knownIdentity?: string,
  ): Promise<void> {
    if (!isCurrent(root, generation)) return;
    let identity = knownIdentity;
    if (identity === undefined) {
      let stats: Stats;
      try {
        stats = await deps.gate.run(root.path, () =>
          lstat(dir), // eslint-disable-line security/detect-non-literal-fs-filename -- inside a configured root folder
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
      identity = identityOf(stats);
    }
    const isNew = ensureWatch(root, generation, dir, identity);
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
    if (watchesStartLate && isNew) {
      listAgainLater(root, generation, dir, new Set(entries.map((entry) => entry.name)));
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

  /** Has the folder listed once more after a quiet period without new
   * watches; by then its own is running. */
  function listAgainLater(
    root: ScanRootFolder,
    generation: number,
    dir: string,
    listed: ReadonlySet<string>,
  ): void {
    if (!isCurrent(root, generation)) return;
    const late: LateWatches = lateWatches.get(root.id) ?? { folders: new Map() };
    lateWatches.set(root.id, late);
    late.folders.set(dir, { listed, named: new Set() });
    clearTimeout(late.timer);
    late.timer = setTimeout(() => {
      void findMissedChanges(root, generation, late);
    }, quietMs);
  }

  /** Reports what appeared in a folder or left it before its watch was
   * running, as the lost change would have. Above all a new folder: without a
   * watch of its own it would hide every later change in it too. A file that
   * only changed in that moment is left to the schedule. */
  async function findMissedChanges(
    root: ScanRootFolder,
    generation: number,
    late: LateWatches,
  ): Promise<void> {
    // A copy: a folder that gets its watch meanwhile waits for the next timer.
    for (const [dir, folder] of [...late.folders]) {
      if (!isCurrent(root, generation)) return;
      let found: ReadonlySet<string>;
      try {
        const names = await deps.gate.run(root.path, () =>
          readdir(dir), // eslint-disable-line security/detect-non-literal-fs-filename -- a watched folder inside a configured root folder
        );
        found = new Set(names);
      } catch {
        // Gone or unreadable now: the next change or the schedule covers it.
        found = folder.listed;
      }
      // Watched again meanwhile: that watch has a listing of its own coming.
      if (late.folders.get(dir) !== folder) continue;
      late.folders.delete(dir);
      for (const name of new Set([...folder.listed, ...found])) {
        if (folder.listed.has(name) === found.has(name) || folder.named.has(name)) continue;
        onEvent(root, generation, dir, name);
      }
    }
  }

  function onWatchError(root: ScanRootFolder, dir: string, error: Error): void {
    const existing = watches.get(dir);
    if (existing !== undefined) {
      existing.handle.close();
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
    // held, and the next sync watches whatever replaced it — a root folder
    // included, whose watch the reconcile re-takes (#647 review).
    deps.logger.warn(
      { rootFolderId: root.id, code: code ?? 'watch_failed' },
      'Watching a media folder stopped',
    );
  }

  function unwatchRoot(root: ScanRootFolder): void {
    const prefix = `${root.path}/`;
    for (const [dir, record] of watches) {
      if (dir === root.path || dir.startsWith(prefix)) {
        record.handle.close();
        watches.delete(dir);
      }
    }
    for (const [key, entry] of pending) {
      if (key.startsWith(`${root.id}\u0000`)) {
        clearTimeout(entry.timer);
        pending.delete(key);
      }
    }
    clearPathChecks(root.id);
    clearTimeout(lateWatches.get(root.id)?.timer);
    lateWatches.delete(root.id);
  }

  function halt(): void {
    for (const record of watches.values()) record.handle.close();
    watches.clear();
    for (const entry of pending.values()) clearTimeout(entry.timer);
    pending.clear();
    roots.clear();
    failedRoots.clear();
    pathChecks.clear();
    for (const late of lateWatches.values()) clearTimeout(late.timer);
    lateWatches.clear();
    selfRetakes.clear();
  }

  /** Whether a configured root's watch no longer belongs to the folder that
   * is there: nothing is watching it, or it is watching a folder that is
   * gone. A disk unmounted and mounted again keeps its row and its path,
   * but the folder below the path is a new one, and the five-minute check
   * is the reconcile this rides on (#647 review). A gate that does not
   * answer is no answer: the watch stands until the next reconcile. */
  async function rootWatchIsStale(root: ScanRootFolder): Promise<boolean> {
    const existing = watches.get(root.path);
    if (existing === undefined) return true;
    let stats: Stats;
    try {
      stats = await deps.gate.run(root.path, () =>
        lstat(root.path), // eslint-disable-line security/detect-non-literal-fs-filename -- a configured root folder
      );
    } catch {
      return false;
    }
    return identityOf(stats) !== existing.identity;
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
    // failed before: watch them again. So does a root whose watch no longer
    // belongs to the folder that is there now (#647 review): a disk mounted
    // again is watched again, within one cycle of the five-minute check.
    const walked: Array<Promise<void>> = [];
    for (const root of list) {
      const known = roots.get(root.id);
      let changed =
        known === undefined || known.path !== root.path || known.moduleId !== root.moduleId;
      if (!changed && !failedRoots.has(root.id)) {
        changed = await rootWatchIsStale(root);
      }
      if (!changed && !failedRoots.has(root.id)) continue;
      if (changed && known !== undefined) {
        // The watch belonged to the folder that is gone: it stops here, and
        // the folder that is there now gets one of its own (#647 review).
        unwatchRoot(known);
      }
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
      // watchers (#647). It gets its own word to say, so a limit still too
      // low stops watching again — and says so again, instead of stopping
      // in silence (#647 review).
      exhausted = false;
      exhaustionLogged = false;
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