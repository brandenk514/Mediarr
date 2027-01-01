/**
 * The folder watcher (issue #647): the quiet debounce, the scan-unit rules,
 * the import's own writes, the watcher exhaustion and the root-folder
 * reconcile — against a fake fs.watch and real, tiny directory trees, so the
 * walking rules are the production ones.
 */
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { audiobookScanUnit } from '@mediarr/module-audiobooks';
import type { RootFolderModule } from '@mediarr/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FsGate } from '../media-files/fs-gate.js';
import type { RootFolderStore } from '../root-folders/store.js';
import type { ScanRootFolder } from './store.js';
import {
  createLibraryFolderWatcher,
  type DirectoryWatchFactory,
  type LibraryFolderWatcher,
  type ScanUnitRule,
} from './watcher.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

/** The next lstat of a path in here waits for `released` and reports when it
 * is `answered`: a disk slow enough for a write to overtake the note. */
const heldLstats = vi.hoisted(
  () => new Map<string, { released: Promise<void>; answered: () => void }>(),
);

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const lstat = async (path: string) => {
    const held = heldLstats.get(path);
    if (held === undefined) return real.lstat(path);
    heldLstats.delete(path);
    await held.released;
    return real.lstat(path).finally(held.answered);
  };
  return { ...real, lstat };
});

const ROOT_ID = 'root-1';
const AT = new Date('2026-12-27T00:00:00Z');

/** The fake fs.watch: records every directory watched and lets a test fire
 * the events and errors a real watch would deliver. */
interface FakeWatch {
  dir: string;
  emit(filename: string | null): void;
  fail(error: Error): void;
  closed: boolean;
}

function fakeWatchDirectory() {
  const watches = new Map<string, FakeWatch>();
  const closedDirs: string[] = [];
  const factory: DirectoryWatchFactory = (dir, onEvent, onError) => {
    const watch: FakeWatch = {
      dir,
      emit: (filename) => onEvent(filename),
      fail: (error) => onError(error),
      closed: false,
    };
    watches.set(dir, watch);
    return {
      close: () => {
        watch.closed = true;
        closedDirs.push(dir);
        watches.delete(dir);
      },
    };
  };
  return { watches, closedDirs, factory };
}

/**
 * fs.watch on macOS, as far as the watcher can tell: all watches share one
 * stream of changes, and opening or closing any of them starts the stream
 * again "from now", so the changes on their way at that moment reach no watch
 * at all. A change stays on its way until the test delivers it.
 */
function fakeSharedStream() {
  const open = new Map<object, { dir: string; tree: boolean; onEvent: (name: string) => void }>();
  let onTheWay: string[] = [];
  const factory: DirectoryWatchFactory = (dir, onEvent, _onError, wholeTree) => {
    const key = {};
    open.set(key, { dir, tree: wholeTree === true, onEvent });
    onTheWay = [];
    return {
      close: () => {
        open.delete(key);
        onTheWay = [];
      },
    };
  };
  return {
    factory,
    openDirs: () => [...open.values()].map((watch) => watch.dir),
    change(path: string): void {
      onTheWay.push(path);
    },
    deliver(): void {
      for (const path of onTheWay.splice(0)) {
        for (const watch of [...open.values()]) {
          if (!path.startsWith(`${watch.dir}/`)) continue;
          const name = path.slice(watch.dir.length + 1);
          if (watch.tree || !name.includes('/')) watch.onEvent(name);
        }
      }
    },
  };
}

const openWatchers: LibraryFolderWatcher[] = [];
const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(openWatchers.splice(0).map((watcher) => watcher.close()));
  await Promise.all(
    tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function tempTree(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mediarr-watcher-'));
  tempRoots.push(dir);
  return dir;
}

/** Longer than any quiet period the tests set, so a fired scan lands. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 150));
}

async function nap(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** Waits for a condition a deferred scan eventually meets, with a deadline
 * so a stuck watcher fails the test instead of hanging the suite. */
async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) throw new Error('condition was not met in time');
    await nap(10);
  }
}

async function harness(
  options: {
    quietMs?: number;
    scanUnits?: Partial<Record<RootFolderModule, ScanUnitRule>>;
    /** The production fs.watch instead of the fake (#647 review): the fake
     * one cannot show a dead watch, and the review asked for real folders
     * and the real fs.watch. */
    realWatch?: boolean;
    watchesStartLate?: boolean;
    /** Runs after the drive answered, before the watcher hears of it. */
    afterAnswer?: () => Promise<void>;
    /** Replaces the fake fs.watch; it is then asked for whole trees. */
    treeWatch?: DirectoryWatchFactory;
  } = {},
) {
  const { watches, closedDirs, factory } = fakeWatchDirectory();
  const trigger = {
    scan: vi.fn(async (rootFolderId: string) => `scan-${rootFolderId}`),
    scanFolder: vi.fn(
      async (rootFolderId: string, folder: string) => `scan-${rootFolderId}-${folder}`,
    ),
  };
  const logger = { warn: vi.fn() };
  let roots: ScanRootFolder[] = [];
  const rootFolders: Pick<RootFolderStore, 'list'> = {
    // The store's rows carry a creation time the watcher never reads.
    list: async () => roots.map((root) => ({ ...root, createdAt: AT })),
  };
  /** Every gate turn the watcher took — the one-check-per-path rule is
   * counted with it (#647 review). */
  const gateRuns = { count: 0 };
  const watcher: LibraryFolderWatcher = createLibraryFolderWatcher({
    // The gate is a pass-through in the tests: the directory listings run
    // directly, which is all the walking rules need.
    gate: {
      run: async (_folder: string, task: () => Promise<unknown>) => {
        gateRuns.count += 1;
        const answer = await task();
        await options.afterAnswer?.();
        return answer;
      },
    } as unknown as FsGate,
    rootFolders,
    trigger,
    logger,
    ...(options.realWatch === true ? {} : { watchDirectory: options.treeWatch ?? factory }),
    ...(options.treeWatch === undefined ? {} : { watchesWholeTree: true }),
    quietMs: options.quietMs ?? 25,
    ...(options.watchesStartLate === undefined
      ? {}
      : { watchesStartLate: options.watchesStartLate }),
    ...(options.scanUnits === undefined ? {} : { scanUnits: options.scanUnits }),
  });
  openWatchers.push(watcher);
  return {
    watcher,
    watches,
    closedDirs,
    trigger,
    logger,
    gateRuns,
    setRoots(next: ScanRootFolder[]) {
      roots = next;
    },
  };
}

type Harness = Awaited<ReturnType<typeof harness>>;

/** Notes a path and then writes it, the way the import does, while the disk
 * is slow to answer the note. A write that does not wait for the note gets
 * its time to land first, so it overtakes the note every time. */
async function noteThenWriteOnSlowDisk(
  watcher: LibraryFolderWatcher,
  path: string,
  write: () => Promise<unknown>,
): Promise<void> {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => (release = resolve));
  const answered = new Promise<void>((resolve) => {
    heldLstats.set(path, { released, answered: resolve });
  });
  const written = (async () => {
    await watcher.noteWrite(path);
    await write();
  })();
  await Promise.race([written, nap(100)]);
  release();
  await answered;
  await written;
}

const errno = (code: string): Error => Object.assign(new Error(`watch failed: ${code}`), { code });

describe('createLibraryFolderWatcher (#647)', () => {
  it('watches every directory of a root folder and skips what a scan skips', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true });
    await mkdir(join(dir, 'Show', 'Extras'), { recursive: true });
    await writeFile(join(dir, 'Show', 'Season 01', 'e01.mkv'), 'x');
    await mkdir(join(dir, 'nested', 'deep'), { recursive: true });
    await mkdir(join(dir, '.hidden'));
    await mkdir(join(dir, '#recycle'));
    // Directly in the root folder it is a title, the way the scan finds it:
    // the skip check carries the folder's own depth (walk.ts, #637).
    await mkdir(join(dir, 'Extras'));
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    expect([...h.watches.keys()].sort()).toEqual(
      [
        dir,
        join(dir, 'Show'),
        join(dir, 'Show', 'Season 01'),
        join(dir, 'Extras'),
        join(dir, 'nested'),
        join(dir, 'nested', 'deep'),
      ].sort(),
    );
    // Files get no watch of their own.
    expect(h.watches.has(join(dir, 'Show', 'Season 01', 'e01.mkv'))).toBe(false);
  });

  it('does not follow a symlinked folder into', async () => {
    const dir = await tempTree();
    const outside = await tempTree();
    await mkdir(join(outside, 'inner'));
    await symlink(outside, join(dir, 'linked'));
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    expect(h.watches.has(dir)).toBe(true);
    expect(h.watches.has(join(dir, 'linked'))).toBe(false);
    expect(h.watches.has(join(dir, 'linked', 'inner'))).toBe(false);
  });

  it('scans the changed folder once it has been quiet', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true });
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Show'))?.emit('Season 01');
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show');
    expect(h.trigger.scan).not.toHaveBeenCalled();
  });

  it('waits for the folder to be quiet — a still-arriving file is not scanned half-done', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness({ quietMs: 80 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    const show = h.watches.get(join(dir, 'Show'));
    show?.emit('e01.mkv');
    await nap(30);
    show?.emit('e02.mkv'); // the copy is still running: the quiet restarts
    await nap(40);
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenCalledOnce();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show');
  });

  it('waits for a folder that just appeared to be quiet before scanning it or the folder above (#647)', async () => {
    // The acceptance: a film copied into a folder that just appeared is not
    // read half-finished — the folder gets its watch at once, the copy feeds
    // the debounce, and the root's scan waits for the quiet below it.
    const dir = await tempTree();
    const movie = join(dir, 'Slow Movie (2026)');
    await mkdir(movie);
    const h = await harness({ quietMs: 100 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    // The folder appears while the copy is about to start.
    h.watches.get(dir)?.emit('Slow Movie (2026)');
    for (let i = 0; i < 50 && !h.watches.has(movie); i++) await nap(5);
    expect(h.watches.has(movie)).toBe(true);
    // The copy runs: chunks arrive faster than the quiet period ends.
    const filling = h.watches.get(movie);
    filling?.emit('Slow Movie (2026).mkv');
    await nap(30);
    filling?.emit('Slow Movie (2026).mkv');
    await nap(30);
    filling?.emit('Slow Movie (2026).mkv');
    // Nothing is scanned while the copy runs: the folder is not quiet, and
    // the root's scan waits for the folder below it.
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    expect(h.trigger.scan).not.toHaveBeenCalled();
    // The copy finishes: the folder is scanned once it is quiet…
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Slow Movie (2026)');
    // …and the root's entry for the folder that appeared waits for the
    // quiet below it, then scans the folder itself — the queue's dedupe
    // folds the two asks into one job. The whole root folder is never read
    // for one new folder (#647 review: only the folder that changed).
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 1);
    expect(h.trigger.scanFolder).toHaveBeenNthCalledWith(2, ROOT_ID, 'Slow Movie (2026)');
    expect(h.trigger.scan).not.toHaveBeenCalled();
  });

  it('waits for a folder below a change before scanning the folder itself', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true });
    const h = await harness({ quietMs: 100 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    // A loose file in the series folder and one in the season folder, the
    // season's collected first: its scan goes first, and the series folder's
    // scan waits for the quiet below it instead of reading the episode
    // half-finished (#647). A sibling or an ancestor never holds a scan.
    h.watches.get(join(dir, 'Show', 'Season 01'))?.emit('e01.mkv');
    await nap(30);
    h.watches.get(join(dir, 'Show'))?.emit('Show - promo.mkv');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show/Season 01');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 1);
    expect(h.trigger.scanFolder).toHaveBeenNthCalledWith(2, ROOT_ID, 'Show');
    expect(h.trigger.scan).not.toHaveBeenCalled();
  });

  it('skips the scan of a folder that disappeared before its quiet ended', async () => {
    // The rename of a series folder: its own watch reports the change, and
    // the folder is gone before the quiet ends. The watch above names the
    // change too, and its scan covers what the gone folder held — a scan of
    // the gone folder would find nothing (#647: one scan per rename).
    const dir = await tempTree();
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true });
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Show'))?.emit(null);
    await rm(join(dir, 'Show'), { recursive: true });
    await settle();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    expect(h.trigger.scan).not.toHaveBeenCalled();
    // The stale watches below the gone folder are dropped with it…
    expect(h.watches.has(join(dir, 'Show'))).toBe(false);
    expect(h.watches.has(join(dir, 'Show', 'Season 01'))).toBe(false);
    // …and the root folder is still watched.
    expect(h.watches.has(dir)).toBe(true);
  });

  it('scans the whole root folder for a change at its top', async () => {
    const dir = await tempTree();
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(dir)?.emit('New Show');
    await settle();
    expect(h.trigger.scan).toHaveBeenCalledWith(ROOT_ID);
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
  });

  it('keeps changes in different folders apart', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show A', 'Season 01'), { recursive: true });
    await mkdir(join(dir, 'Show B', 'Season 01'), { recursive: true });
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Show A', 'Season 01'))?.emit('e01.mkv');
    h.watches.get(join(dir, 'Show B', 'Season 01'))?.emit('e01.mkv');
    await settle();
    // Two folders, two scans, nothing else — the changes stay apart. Which
    // folder is queued first is not part of the contract: siblings never
    // wait for each other, and the two quiet windows end interleaved.
    expect(h.trigger.scanFolder).toHaveBeenCalledTimes(2);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show A/Season 01');
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show B/Season 01');
  });

  it('keeps the import’s own writes out of the watcher', async () => {
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    await mkdir(movie);
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    // The placement notes the file and its folder before the events land.
    await h.watcher.noteWrite(`${movie}/The Movie (1999).mkv`);
    await h.watcher.noteWrite(movie);
    h.watches.get(movie)?.emit('The Movie (1999).mkv');
    h.watches.get(dir)?.emit('The Movie (1999)');
    await settle();
    // The import asks for the scan of the folder itself (#639) — not a
    // second one from the watcher (#647).
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    expect(h.trigger.scan).not.toHaveBeenCalled();
  });

  it('filters the paths collected before the note landed', async () => {
    // The event is collected while the import is still placing: the note
    // comes before the quiet ends, and the scan it collected stays out.
    // The note carries the state the placed file has (#647 review), so the
    // check at the quiet's end matches it instead of guessing.
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    await writeFile(join(dir, 'Show', 'Show - S01E01.mkv'), 'x');
    const h = await harness({ quietMs: 80 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Show'))?.emit('Show - S01E01.mkv');
    await h.watcher.noteWrite(`${join(dir, 'Show')}/Show - S01E01.mkv`);
    await settle();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    expect(h.trigger.scan).not.toHaveBeenCalled();
  });

  it('knows a folder the import creates when the disk is slow to answer the note', async () => {
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    const file = join(movie, 'The Movie (1999).mkv');
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    await noteThenWriteOnSlowDisk(h.watcher, movie, () => mkdir(movie));
    // The file lands in the folder a moment later, which changes the
    // folder's own time: a note that kept the empty folder's state would
    // take that for somebody else's change.
    await nap(20);
    await writeFile(file, 'x');
    await h.watcher.noteWrite(file);
    h.watches.get(dir)?.emit('The Movie (1999)');
    await settle();
    expect(h.trigger.scan).not.toHaveBeenCalled();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
  });

  it('knows the copy’s partial name when the disk is slow to answer the note', async () => {
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    const partial = join(movie, '.mediarr-0123456789abcdef.partial');
    const file = join(movie, 'The Movie (1999).mkv');
    await mkdir(movie);
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    await noteThenWriteOnSlowDisk(h.watcher, partial, () => writeFile(partial, 'x'));
    h.watches.get(movie)?.emit(basename(partial));
    // The copy finishes: the name that is gone is the import's own rename,
    // not a file somebody deleted.
    await rename(partial, file);
    h.watches.get(movie)?.emit(basename(partial));
    h.watches.get(movie)?.emit(basename(file));
    await h.watcher.noteWrite(file);
    await settle();
    expect(h.trigger.scan).not.toHaveBeenCalled();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
  });

  it('watches a folder the import created even though the import scans it', async () => {
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    await mkdir(movie);
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    await h.watcher.noteWrite(`${movie}/The Movie (1999).mkv`);
    await h.watcher.noteWrite(movie);
    h.watches.get(dir)?.emit('The Movie (1999)');
    await settle();
    // The note keeps the import's scan out…
    expect(h.trigger.scan).not.toHaveBeenCalled();
    // …but the folder is watched from then on, for the changes that follow.
    expect(h.watches.has(movie)).toBe(true);
  });

  it('scans the module’s scan unit, not the folder a change landed in', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Author', 'Book', 'disc1'), { recursive: true });
    const h = await harness({
      scanUnits: {
        // An audiobook's folders belong together: any change below the book
        // scans the book (#406).
        books: (folder) => (folder.startsWith('Author/') ? 'Author' : folder),
      },
    });
    h.setRoots([{ id: ROOT_ID, moduleId: 'books', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Author', 'Book'))?.emit('book.epub');
    h.watches.get(join(dir, 'Author', 'Book', 'disc1'))?.emit('01-track.m4b');
    await settle();
    // Both changes belong to the same unit: one scan of the wider folder.
    expect(h.trigger.scanFolder).toHaveBeenCalledOnce();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Author');
  });

  it('scans an audiobook’s book folder for a change below its discs (#406)', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Author', 'Book', 'CD1'), { recursive: true });
    const h = await harness({ scanUnits: { audiobooks: audiobookScanUnit } });
    h.setRoots([{ id: ROOT_ID, moduleId: 'audiobooks', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Author', 'Book'))?.emit('01-track.m4b');
    h.watches.get(join(dir, 'Author', 'Book', 'CD1'))?.emit('02-track.m4b');
    await settle();
    // The book is the unit for both: one scan of it, not of the disc folder
    // a change landed in — the way #404's grouping treats the discs.
    expect(h.trigger.scanFolder).toHaveBeenCalledOnce();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Author/Book');
  });

  it('falls back to the changed folder when a rule’s answer is unusable', async () => {
    for (const rule of [
      (folder: string) => `${folder}/sub`, // below the change
      () => '../escape', // out of the root folder
      () => '/absolute', // not relative at all
    ] satisfies ScanUnitRule[]) {
      const dir = await tempTree();
      await mkdir(join(dir, 'Show'));
      const h = await harness({ scanUnits: { tv: rule } });
      h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
      await h.watcher.setEnabled(true);
      h.watches.get(join(dir, 'Show'))?.emit('e01.mkv');
      await settle();
      expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show');
    }
  });

  it('stops with one clear warning when the system runs out of file watchers', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    const watchedRoot = h.watches.get(dir);
    h.watches.get(join(dir, 'Show'))?.fail(errno('ENOSPC'));
    expect(h.logger.warn).toHaveBeenCalledOnce();
    expect(h.logger.warn).toHaveBeenCalledWith(
      { rootFolderId: ROOT_ID, code: 'file_watchers_exhausted' },
      expect.stringContaining('ran out of file watchers'),
    );
    // Every watch stopped, and changes no longer reach the scanner…
    expect(h.watches.size).toBe(0);
    expect(h.closedDirs).toContain(dir);
    watchedRoot?.emit('e02.mkv'); // a stale handle: the exhausted guard holds
    await settle();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    // Turning watching back on retries it (#647) — the schedule, which lives
    // apart from the watcher, keeps running whatever happens here.
    await h.watcher.setEnabled(true);
    expect(h.watches.has(dir)).toBe(true);
    expect(h.watches.has(join(dir, 'Show'))).toBe(true);
    // The turn-on gave the warning its own word to say (#647 review): a
    // limit still too low stops watching again — and says so again, instead
    // of stopping in silence. One warning per turn-on.
    h.watches.get(dir)?.fail(errno('EMFILE'));
    expect(h.logger.warn).toHaveBeenCalledTimes(2);
  });

  it('lets a queue that does not answer cost the change its early scan', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness();
    h.trigger.scanFolder.mockRejectedValue(new Error('queue down'));
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Show'))?.emit('e01.mkv');
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenCalledOnce();
    expect(h.logger.warn).toHaveBeenCalledWith(
      { rootFolderId: ROOT_ID, folder: 'Show', code: 'scan_queue_failed' },
      'Change-triggered library scan could not be queued',
    );
  });

  it('follows root folders added, moved and removed without a restart', async () => {
    const first = await tempTree();
    await mkdir(join(first, 'Show'));
    const second = await tempTree();
    const moved = await tempTree();
    const h = await harness();
    h.setRoots([{ id: 'root-a', moduleId: 'tv', path: first }]);
    await h.watcher.setEnabled(true);
    expect(h.watches.has(join(first, 'Show'))).toBe(true);

    // A folder added: watched without a restart.
    h.setRoots([
      { id: 'root-a', moduleId: 'tv', path: first },
      { id: 'root-b', moduleId: 'movies', path: second },
    ]);
    await h.watcher.sync();
    expect(h.watches.has(second)).toBe(true);
    expect(h.watches.has(join(first, 'Show'))).toBe(true);

    // A folder moved: the old watches stop, the new path is watched.
    h.setRoots([
      { id: 'root-a', moduleId: 'tv', path: moved },
      { id: 'root-b', moduleId: 'movies', path: second },
    ]);
    await h.watcher.sync();
    expect(h.watches.has(first)).toBe(false);
    expect(h.watches.has(join(first, 'Show'))).toBe(false);
    expect(h.watches.has(moved)).toBe(true);

    // A folder removed: its watches stop, and its stale events are ignored.
    const stale = h.watches.get(moved);
    h.setRoots([{ id: 'root-b', moduleId: 'movies', path: second }]);
    await h.watcher.sync();
    expect(h.watches.has(moved)).toBe(false);
    expect(h.watches.has(second)).toBe(true);
    stale?.emit('whatever.mkv');
    await settle();
    expect(h.trigger.scan).not.toHaveBeenCalled();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
  });

  it('turns watching off and on from the settings', async () => {
    const dir = await tempTree();
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    expect(h.watches.has(dir)).toBe(true);
    const watchedRoot = h.watches.get(dir);
    await h.watcher.setEnabled(false);
    expect(h.watches.size).toBe(0);
    // Off means off: an event on a stale handle scans nothing.
    watchedRoot?.emit('x.mkv');
    await settle();
    expect(h.trigger.scan).not.toHaveBeenCalled();
    await h.watcher.setEnabled(true);
    expect(h.watches.has(dir)).toBe(true);
    h.watches.get(dir)?.emit('y.mkv');
    await settle();
    expect(h.trigger.scan).toHaveBeenCalledWith(ROOT_ID);
  });

  it('gives a folder that appeared a watch of its own', async () => {
    const dir = await tempTree();
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    // The series folder is copied in while the server runs.
    await mkdir(join(dir, 'New Show', 'Season 01'), { recursive: true });
    h.watches.get(dir)?.emit('New Show');
    await settle();
    // The folder that appeared is scanned itself — the whole root folder is
    // not read for one new folder (#647 review).
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'New Show');
    expect(h.trigger.scan).not.toHaveBeenCalled();
    expect(h.watches.has(join(dir, 'New Show'))).toBe(true);
    expect(h.watches.has(join(dir, 'New Show', 'Season 01'))).toBe(true);
    // Changes below the new folder reach the watcher from then on.
    h.watches.get(join(dir, 'New Show', 'Season 01'))?.emit('e01.mkv');
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'New Show/Season 01');
  });

  it('finds a folder that appeared before the watch above it was running', async () => {
    // fs.watch on macOS: the watch is there, but the change is never named.
    const dir = await tempTree();
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true });
    const h = await harness({ watchesStartLate: true });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    await mkdir(join(dir, 'Show', 'Season 02'));
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0);
    // The lost change gets its scan, and only that one: nothing happened to
    // the folders that were there from the start.
    await settle();
    expect(h.trigger.scanFolder.mock.calls).toEqual([[ROOT_ID, 'Show']]);
    expect(h.trigger.scan).not.toHaveBeenCalled();
    // The folder is watched like any other from now on.
    h.watches.get(join(dir, 'Show', 'Season 02'))?.emit('Show - S02E01.mkv');
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenLastCalledWith(ROOT_ID, 'Show/Season 02');
  });

  it('does not take a folder it cannot list a second time for an emptied one', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true });
    let unreadable = false;
    const h = await harness({
      watchesStartLate: true,
      afterAnswer: async () => {
        if (unreadable) throw errno('EIO');
      },
    });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    unreadable = true;
    await settle();
    expect(h.trigger.scan).not.toHaveBeenCalled();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
  });

  describe('when every new watch loses the changes on their way (macOS)', () => {
    async function onSharedStream(folders: string[], options: { late?: boolean } = {}) {
      const dir = await tempTree();
      for (const folder of folders) await mkdir(join(dir, folder), { recursive: true });
      const stream = fakeSharedStream();
      const h = await harness({
        treeWatch: stream.factory,
        ...(options.late === true ? { watchesStartLate: true } : {}),
      });
      h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
      await h.watcher.setEnabled(true);
      return { dir, stream, h };
    }

    it('notices a change below a folder that was just renamed', async () => {
      const { dir, stream, h } = await onSharedStream(['Show/Season 01']);
      await rename(join(dir, 'Show'), join(dir, 'Show (2)'));
      const episode = join(dir, 'Show (2)', 'Season 01', 'e02.mkv');
      await writeFile(episode, 'x');
      stream.change(join(dir, 'Show'));
      stream.change(join(dir, 'Show (2)'));
      stream.deliver();
      // On its way while the watcher turns to the new folder.
      stream.change(episode);
      await settle();
      stream.deliver();
      await settle();
      expect(h.trigger.scan).toHaveBeenCalledWith(ROOT_ID);
      expect(h.trigger.scanFolder.mock.calls).toEqual([
        [ROOT_ID, 'Show (2)'],
        [ROOT_ID, 'Show (2)/Season 01'],
      ]);
    });

    it('notices a change in a folder watched all along while another folder appears', async () => {
      const { dir, stream, h } = await onSharedStream(['Old Show/Season 01']);
      await mkdir(join(dir, 'New Show', 'Season 01'), { recursive: true });
      stream.change(join(dir, 'New Show'));
      stream.deliver();
      stream.change(join(dir, 'Old Show', 'Season 01', 'e02.mkv'));
      await settle();
      stream.deliver();
      await settle();
      expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Old Show/Season 01');
      expect(stream.openDirs()).toEqual([dir]);
    });

    it('leaves out the changes inside a folder a scan skips', async () => {
      const { dir, stream, h } = await onSharedStream(['Show/Extras', '#recycle']);
      stream.change(join(dir, 'Show', 'Extras', 'clip.mkv'));
      stream.change(join(dir, '#recycle', 'old.mkv'));
      stream.deliver();
      await settle();
      expect(h.trigger.scanFolder).not.toHaveBeenCalled();
      expect(h.trigger.scan).not.toHaveBeenCalled();
    });

    it('watches what a folder gained while it had another name', async () => {
      const { dir, stream, h } = await onSharedStream(['Show/Season 01']);
      // Renamed and back: the folder watched before, with one more in it.
      await rename(join(dir, 'Show'), join(dir, 'Away'));
      await mkdir(join(dir, 'Away', 'Season 02'));
      await rename(join(dir, 'Away'), join(dir, 'Show'));
      stream.change(join(dir, 'Away'));
      stream.change(join(dir, 'Show'));
      stream.deliver();
      await settle();
      stream.change(join(dir, 'Show', 'Season 02', 'e01.mkv'));
      stream.deliver();
      await settle();
      expect(h.trigger.scanFolder).toHaveBeenLastCalledWith(ROOT_ID, 'Show/Season 02');
    });

    it('forgets a folder that is gone, and watches the root folder again after a remount', async () => {
      const { dir, stream, h } = await onSharedStream(['Show/Season 01'], { late: true });
      await rm(join(dir, 'Show'), { recursive: true });
      stream.change(join(dir, 'Show'));
      stream.deliver();
      await settle();
      await settle();
      expect(h.trigger.scan).toHaveBeenCalledOnce();
      stream.change(join(dir, 'Show', 'Season 01', 'late.mkv'));
      stream.deliver();
      await settle();
      expect(h.trigger.scanFolder).not.toHaveBeenCalled();
      await rename(dir, `${dir}-old`);
      tempRoots.push(`${dir}-old`);
      await mkdir(join(dir, 'Film'), { recursive: true });
      await h.watcher.sync();
      expect(stream.openDirs()).toEqual([dir]);
      stream.change(join(dir, 'Film', 'film.mkv'));
      stream.deliver();
      await settle();
      expect(h.trigger.scanFolder).toHaveBeenLastCalledWith(ROOT_ID, 'Film');
    });
  });

  it('finds a file that landed before the watch of its new folder was running', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Copying Movie (2026)'));
    const h = await harness({ watchesStartLate: true, quietMs: 60 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    // Long enough for the second listing of the folders that were there.
    await settle();
    const film = join(dir, 'Arrived Movie (2026)');
    await mkdir(film);
    h.watches.get(dir)?.emit('Arrived Movie (2026)');
    await waitFor(() => h.watches.has(film));
    // Its first file is never named. A copy elsewhere holds the scan of the
    // root folder back, so only the film's own scan can find the file now.
    await writeFile(join(film, 'Arrived Movie (2026).mkv'), 'x');
    const copying = setInterval(
      () => h.watches.get(join(dir, 'Copying Movie (2026)'))?.emit('copy.mkv'),
      10,
    );
    try {
      await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0);
    } finally {
      clearInterval(copying);
    }
    expect(h.trigger.scanFolder.mock.calls).toEqual([[ROOT_ID, 'Arrived Movie (2026)']]);
  });

  describe('while a copy into another folder keeps running', () => {
    /** A root folder with a copy that names its file faster than the quiet
     * period ends, until the test stops it. */
    async function whileCopying(run: (dir: string, h: Harness) => Promise<void>): Promise<void> {
      const dir = await tempTree();
      await mkdir(join(dir, 'Copying Movie (2026)'));
      await mkdir(join(dir, 'Old Movie (2025)'));
      const h = await harness({ quietMs: 60 });
      h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
      await h.watcher.setEnabled(true);
      const copy = () => h.watches.get(join(dir, 'Copying Movie (2026)'))?.emit('copy.mkv');
      copy();
      const copying = setInterval(copy, 10);
      try {
        await run(dir, h);
      } finally {
        clearInterval(copying);
      }
    }

    it('scans a new folder that had its file before its watch', async () => {
      await whileCopying(async (dir, h) => {
        const film = join(dir, 'Arrived Movie (2026)');
        await mkdir(film);
        await writeFile(join(film, 'Arrived Movie (2026).mkv'), 'x');
        // The only change there is: no watch saw the file arrive.
        h.watches.get(dir)?.emit('Arrived Movie (2026)');
        await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0);
        // Once, however long the other copy still takes.
        await settle();
        expect(h.trigger.scanFolder.mock.calls).toEqual([[ROOT_ID, 'Arrived Movie (2026)']]);
        expect(h.trigger.scan).not.toHaveBeenCalled();
      });
    });

    it('does not scan a new folder that is still being copied into', async () => {
      await whileCopying(async (dir, h) => {
        const film = join(dir, 'Arriving Movie (2026)');
        await mkdir(join(film, 'Disc 1'), { recursive: true });
        h.watches.get(dir)?.emit('Arriving Movie (2026)');
        await waitFor(() => h.watches.has(join(film, 'Disc 1')));
        const arriving = setInterval(() => h.watches.get(join(film, 'Disc 1'))?.emit('a.mkv'), 10);
        try {
          await settle();
          await settle();
          expect(h.trigger.scanFolder).not.toHaveBeenCalled();
        } finally {
          clearInterval(arriving);
        }
        await waitFor(() =>
          h.trigger.scanFolder.mock.calls.some((call) => call[1] === 'Arriving Movie (2026)'),
        );
        expect(h.trigger.scan).not.toHaveBeenCalled();
      });
    });

    it('scans a renamed folder at once and the root folder after the copy', async () => {
      let watched: Harness | undefined;
      await whileCopying(async (dir, h) => {
        watched = h;
        await rename(join(dir, 'Old Movie (2025)'), join(dir, 'New Movie (2025)'));
        h.watches.get(dir)?.emit('Old Movie (2025)');
        h.watches.get(dir)?.emit('New Movie (2025)');
        await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0);
        await settle();
        // The gone name needs the whole root folder, which holds the copy.
        expect(h.trigger.scan).not.toHaveBeenCalled();
      });
      await waitFor(() => (watched?.trigger.scan.mock.calls.length ?? 0) > 0);
      await settle();
      expect(watched?.trigger.scan).toHaveBeenCalledOnce();
      expect(watched?.trigger.scanFolder.mock.calls.map((call) => call[1])).toEqual([
        'New Movie (2025)',
        'Copying Movie (2026)',
      ]);
    });

    it('keeps a folder of the import out of the scans', async () => {
      let watched: Harness | undefined;
      await whileCopying(async (dir, h) => {
        watched = h;
        const film = join(dir, 'Imported Movie (2026)');
        await h.watcher.noteWrite(film);
        await mkdir(film);
        await writeFile(join(film, 'Imported Movie (2026).mkv'), 'x');
        h.watches.get(dir)?.emit('Imported Movie (2026)');
        await settle();
        await settle();
        expect(h.trigger.scanFolder).not.toHaveBeenCalled();
      });
      await waitFor(() => (watched?.trigger.scanFolder.mock.calls.length ?? 0) > 0);
      await settle();
      expect(watched?.trigger.scanFolder.mock.calls).toEqual([[ROOT_ID, 'Copying Movie (2026)']]);
      expect(watched?.trigger.scan).not.toHaveBeenCalled();
    });
  });

  it('finds a rename that happened before the watch above it was running', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness({ watchesStartLate: true });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    await rename(join(dir, 'Show'), join(dir, 'Show (2)'));
    await waitFor(() => h.trigger.scan.mock.calls.length > 0);
    // The new name has its own scan; the old one needs the root folder's.
    expect(h.trigger.scanFolder.mock.calls).toEqual([[ROOT_ID, 'Show (2)']]);
    expect(h.trigger.scan.mock.calls).toEqual([[ROOT_ID]]);
  });

  it('does not scan again for a file whose change was named', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness({ watchesStartLate: true, quietMs: 60 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    await writeFile(join(dir, 'Show', 'e01.mkv'), 'x');
    h.watches.get(join(dir, 'Show'))?.emit('e01.mkv');
    await settle();
    // Nor for its removal.
    await rm(join(dir, 'Show', 'e01.mkv'));
    h.watches.get(join(dir, 'Show'))?.emit('e01.mkv');
    await settle();
    await settle();
    expect(h.trigger.scanFolder.mock.calls).toEqual([
      [ROOT_ID, 'Show'],
      [ROOT_ID, 'Show'],
    ]);
  });

  it('keeps a folder of the import out of the scans when its change was lost', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness({ watchesStartLate: true });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    const season = join(dir, 'Show', 'Season 01');
    h.watcher.noteWrite(season);
    await mkdir(season);
    await waitFor(() => h.watches.has(season));
    await settle();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    expect(h.trigger.scan).not.toHaveBeenCalled();
  });

  it('lists no folder again after watching was turned off', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness({ watchesStartLate: true });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    const turns = h.gateRuns.count;
    await h.watcher.setEnabled(false);
    await mkdir(join(dir, 'Show', 'Season 01'));
    await settle();
    expect(h.gateRuns.count).toBe(turns);
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
  });

  it('retries a root folder it could not watch', async () => {
    const dir = await tempTree();
    const missing = join(dir, 'not-mounted-yet');
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: missing }]);
    await h.watcher.setEnabled(true);
    expect(h.logger.warn).toHaveBeenCalledWith(
      { rootFolderId: ROOT_ID, code: 'ENOENT' },
      'A media folder could not be watched',
    );
    expect(h.watches.size).toBe(0);
    // The mount appears: the next reconcile watches it — the schedule
    // covered the folder until then (#647).
    await mkdir(join(missing, 'Show'), { recursive: true });
    await h.watcher.sync();
    expect(h.logger.warn).toHaveBeenCalledOnce();
    expect(h.watches.has(missing)).toBe(true);
    expect(h.watches.has(join(missing, 'Show'))).toBe(true);
  });

  it('re-establishes a root watch that stopped on the next reconcile', async () => {
    // A watch error takes the root's watch down, and the row stays the
    // same: nothing in the store says the folder changed. The reconcile the
    // five-minute check rides on is what notices the watch is gone and
    // takes it again — the way a disk mounted again is watched again
    // (#647 review).
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    expect(h.watches.has(dir)).toBe(true);
    h.watches.get(dir)?.fail(errno('EIO'));
    expect(h.logger.warn).toHaveBeenCalledWith(
      { rootFolderId: ROOT_ID, code: 'EIO' },
      'Watching a media folder stopped',
    );
    expect(h.watches.has(dir)).toBe(false);
    // The row is the same and the folder is the same — only the reconcile
    // notices the watch is gone.
    await h.watcher.sync();
    expect(h.watches.has(dir)).toBe(true);
    expect(h.watches.has(join(dir, 'Show'))).toBe(true);
    // Changes reach the watcher from then on.
    h.watches.get(join(dir, 'Show'))?.emit('e02.mkv');
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show');
  });

  it('takes the watch again when a change names the root folder itself', async () => {
    // The shape Linux's inotify reports for the deletion of a watched
    // directory: a change that names the folder itself, arriving while the
    // watch is still alive to report it. The folder is deleted and made
    // again under the same path — and a made-again folder can keep the
    // device and inode of the one that is gone, which is why the event,
    // not the identity the reconcile compares, has to be the sign (#647
    // review): the watch that is gone must not be the watch that stays.
    const dir = await tempTree();
    const own = basename(dir);
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    expect(h.watches.has(dir)).toBe(true);
    // The folder is gone and made again, and the change it made arrives
    // named by the folder's own name — the real watch's report.
    await rm(dir, { recursive: true });
    await mkdir(dir);
    h.watches.get(dir)?.emit(own);
    await settle();
    // The watch that belonged to the folder that is gone stopped, and the
    // folder that is there now is watched — whatever device and inode the
    // made-again folder kept (#647 review).
    expect(h.closedDirs).toContain(dir);
    expect(h.watches.has(dir)).toBe(true);
    // Changes below the folder that is there now reach the scanner.
    await mkdir(join(dir, 'Show'));
    h.watches.get(dir)?.emit('Show');
    await settle();
    h.watches.get(join(dir, 'Show'))?.emit('e01.mkv');
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show');
  });

  it('keeps a child of the folder’s own name a child, not the folder itself', async () => {
    // A change that names the folder's own name is not always the folder
    // itself: a child may carry the name. The child is there, so the event
    // is the child's change, and the folder's own watch stands (#647
    // review) — a re-take on every such event would stop and re-open the
    // watching for nothing.
    const dir = await tempTree();
    const own = basename(dir);
    await mkdir(join(dir, own));
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    expect(h.watches.has(dir)).toBe(true);
    expect(h.watches.has(join(dir, own))).toBe(true);
    h.watches.get(dir)?.emit(own);
    await settle();
    expect(h.closedDirs).not.toContain(dir);
    expect(h.watches.has(dir)).toBe(true);
  });

  it('forgets the scans it had not queued yet when it closes', async () => {
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness({ quietMs: 50 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Show'))?.emit('e01.mkv');
    await h.watcher.close();
    await settle();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    expect(h.watches.size).toBe(0);
    // Closing twice, and turning it on after a close, are no-ops.
    await h.watcher.close();
    await h.watcher.setEnabled(true);
    expect(h.watches.size).toBe(0);
  });

  it('keeps the watch a reconcile took while a re-take waited for the drive', async () => {
    const dir = await tempTree();
    let isSlow = false;
    let waiting = 0;
    let goOn = () => {};
    const slowAnswer = new Promise<void>((resolve) => (goOn = resolve));
    const h = await harness({
      afterAnswer: async () => {
        if (!isSlow) return;
        waiting += 1;
        await slowAnswer;
      },
    });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    // Another folder is there now; the old one keeps its inode to itself.
    await rename(dir, `${dir}-old`);
    tempRoots.push(`${dir}-old`);
    await mkdir(dir);
    isSlow = true;
    h.watches.get(dir)?.emit(basename(dir));
    await waitFor(() => waiting === 1);
    isSlow = false;
    await h.watcher.sync();
    const taken = h.watches.get(dir);
    expect(taken).toBeDefined();
    goOn();
    await settle();
    expect(h.watches.get(dir)).toBe(taken);
    expect(taken?.closed).toBe(false);
  });
});

/**
 * The review's own ask (#647): real folders and the real fs.watch — the
 * fake one cannot show a dead watch. Every test here drives the filesystem
 * and waits for the scan the production watcher queues from the events a
 * real watch delivers. The platforms differ — FSEvents on macOS, inotify on
 * the CI's Linux — and a watch that survives a deleted path on one does not
 * on the other, so the waits carry a real deadline and the tests assert the
 * outcome, never the platform's way of getting there.
 */
describe('createLibraryFolderWatcher on the real fs.watch (#647 review)', () => {
  const REAL_QUIET_MS = 300;

  /** A pause before the watch starts: on macOS FSEvents hands a watch that
   * begins right after a folder was made the recent history of that folder,
   * and the setup folders are not the change these tests are about. In
   * production the folders long predate the watcher; the pause stands in
   * for that. Where the watch delivers only what happens after it, the
   * pause is dead time and nothing more. */
  const SETTLE_MS = 400;

  /** The production fs.watch on real temp folders. */
  async function realHarness() {
    return harness({ quietMs: REAL_QUIET_MS, realWatch: true });
  }

  it('watches a folder that was deleted and made again', async () => {
    // Point 1 of the review: a folder deleted and made again within the
    // quiet time keeps its old, dead watch — the watch has to belong to the
    // folder that is there now.
    const dir = await tempTree();
    const film = join(dir, 'Film');
    await mkdir(film);
    await writeFile(join(film, 'first.mkv'), 'x');
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    // The folder is gone and made again under the same path: the watch that
    // belonged to the folder that is gone belongs to nothing now.
    await rm(film, { recursive: true });
    await mkdir(film);
    await nap(50);
    // A change inside the folder that is there now reaches the scanner —
    // the dead watch is gone, and the new folder is watched.
    await writeFile(join(film, 'second.mkv'), 'x');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Film');
    // The new folder stays watched: a later change is noticed too.
    await writeFile(join(film, 'later.mkv'), 'x');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 1, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenLastCalledWith(ROOT_ID, 'Film');
    // Only the folder that changed is scanned — never the whole root.
    expect(h.trigger.scan).not.toHaveBeenCalled();
  }, 20_000);

  it('watches a root folder remounted under the same path', async () => {
    // Point 2 of the review: a disk mounted again is not watched again —
    // the row never changes, and the five-minute check's sync is what has
    // to re-establish the watch. The test stands in for the mount: the
    // folder under the path is gone and a new one is there.
    const dir = await tempTree();
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    await rm(dir, { recursive: true });
    await mkdir(dir);
    // The reconcile the schedule rides on: the folder that is there now
    // gets the watch, even though the row says nothing changed.
    await h.watcher.sync();
    // The removal can be noticed too, and then queues a scan of the whole
    // root folder. A folder made before that one has run is part of it and
    // gets no scan of its own, so let it pass: what counts is that a later
    // change reaches the watch of the new folder.
    await nap(SETTLE_MS + REAL_QUIET_MS);
    await mkdir(join(dir, 'Show'));
    await writeFile(join(dir, 'Show', 'e01.mkv'), 'x');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show');
  }, 20_000);

  it('keeps the folders an import creates out of its scans', async () => {
    // Point 3 of the review: every folder the import creates is noted
    // before it is created — a new series folder is not read as a change of
    // the whole root folder, and the import asks for the scan itself (#639).
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    await h.watcher.noteWrite(join(dir, 'Show'));
    await h.watcher.noteWrite(join(dir, 'Show', 'Season 01'));
    await mkdir(join(dir, 'Show', 'Season 01'));
    await h.watcher.noteWrite(join(dir, 'Show', 'Season 01', 'Show - S01E01.mkv'));
    await writeFile(join(dir, 'Show', 'Season 01', 'Show - S01E01.mkv'), 'x');
    await nap(600);
    // The import's own changes: no scan from the watcher.
    expect(h.trigger.scan).not.toHaveBeenCalled();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    // A change that is not the import's own is still noticed.
    await writeFile(join(dir, 'Show', 'Season 01', 'Show - S01E02.mkv'), 'x');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Show/Season 01');
  }, 20_000);

  it('keeps the copy’s partial name out of its scans', async () => {
    // Point 3 of the review: the partial name is noted before the copy
    // writes a byte — the watcher must not read the copy as a change of the
    // film folder, and the rename away from the partial name is the
    // import's own.
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    await h.watcher.noteWrite(movie);
    await mkdir(movie);
    await nap(50);
    const partial = join(movie, '.mediarr-0123456789abcdef.partial');
    await h.watcher.noteWrite(partial);
    await writeFile(partial, 'x');
    await nap(50);
    await writeFile(partial, 'yy');
    // The copy finishes: the partial is renamed to the film's name, and the
    // import notes the placed file.
    await rename(partial, join(movie, 'The Movie (1999).mkv'));
    await h.watcher.noteWrite(join(movie, 'The Movie (1999).mkv'));
    await nap(600);
    expect(h.trigger.scan).not.toHaveBeenCalled();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
  }, 20_000);

  it('notices a change soon after the import noted the path', async () => {
    // Point 4 of the review: the import's own write is ignored by its
    // state, not by the path — a change that is gone is a real change, and
    // the library does not wait for the schedule.
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    const file = join(movie, 'The Movie (1999).mkv');
    await mkdir(movie);
    await writeFile(file, 'x');
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    // The import placed the file and noted it; the note carries the state
    // the file has.
    await h.watcher.noteWrite(file);
    await nap(400);
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    // The file is deleted right after: the note's own answer says the path
    // is gone — a real change, not the import's write.
    await rm(file);
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'The Movie (1999)');
    // And the file is put back, changed: the note no longer matches what
    // is there — also a real change.
    await writeFile(file, 'a longer file than before');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 1, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenLastCalledWith(ROOT_ID, 'The Movie (1999)');
  }, 20_000);

  it('scans a new film folder itself, not the whole root folder', async () => {
    // Point 5 of the review: a new film does not read the whole root
    // folder — the folder that appeared is scanned itself.
    const dir = await tempTree();
    for (const name of [
      'Movie One (2020)',
      'Movie Two (2020)',
      'Movie Three (2020)',
      'Movie Four (2020)',
      'Movie Five (2020)',
    ]) {
      await mkdir(join(dir, name));
    }
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    await mkdir(join(dir, 'Arrived Movie (2026)'));
    await nap(50);
    await writeFile(join(dir, 'Arrived Movie (2026)', 'Arrived Movie (2026).mkv'), 'x');
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Arrived Movie (2026)');
    // The whole root folder is never read for one new folder.
    expect(h.trigger.scan).not.toHaveBeenCalled();
  }, 20_000);

  it('scans a title that finished while another is still copying', async () => {
    // Point 5 of the review: titles do not wait for each other — a film
    // that finished is scanned while the copy of another is still running.
    const dir = await tempTree();
    await mkdir(join(dir, 'Copying Movie (2026)'));
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    // A copy is running in the background: chunks land faster than the
    // quiet period ends, so the copying folder is never quiet while it
    // runs. The copy keeps running while the test below watches what the
    // watcher does — a blocked loop would stop the chunks and let the
    // copying folder's quiet end.
    const copying = join(dir, 'Copying Movie (2026)', 'copy.mkv');
    const copyingDone = (async () => {
      try {
        for (let i = 0; i < 20; i += 1) {
          await writeFile(copying, 'x'.repeat(i + 1));
          await nap(60);
        }
      } catch {
        // An assertion below ended the test early: the copy stops where it
        // stands, and the cleanup removes the folder underneath it.
      }
    })();
    // Midway, another film arrives whole.
    await nap(200);
    await mkdir(join(dir, 'Arrived Movie (2026)'));
    await nap(50);
    await writeFile(join(dir, 'Arrived Movie (2026)', 'Arrived Movie (2026).mkv'), 'x');
    // The arrived film is scanned while the copy is still running…
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0, 10_000);
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Arrived Movie (2026)');
    // …and the copying folder is not scanned while its copy runs: the copy
    // feeds its debounce, and the quiet never ends.
    expect(
      h.trigger.scanFolder.mock.calls.some((call) => call[1] === 'Copying Movie (2026)'),
    ).toBe(false);
    // The copy finishes: the folder is scanned once it is quiet.
    await copyingDone;
    await waitFor(
      () => h.trigger.scanFolder.mock.calls.some((call) => call[1] === 'Copying Movie (2026)'),
      10_000,
    );
  }, 20_000);

  it('scans the renamed folder itself, so nothing is missing', async () => {
    // Point 5 of the review: the rename of a series must still end with
    // nothing missing — the folder that is there now is scanned itself, and
    // the root folder's scan covers the rename's other side.
    const dir = await tempTree();
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true });
    await writeFile(join(dir, 'Show', 'Season 01', 'Show - S01E01.mkv'), 'x');
    await writeFile(join(dir, 'Show', 'Season 01', 'Show - S01E02.mkv'), 'x');
    await writeFile(join(dir, 'Show', 'Season 01', 'Show - S01E03.mkv'), 'x');
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    await rename(join(dir, 'Show'), join(dir, 'Show (2)'));
    // The folder that is there now is scanned itself…
    await waitFor(
      () => h.trigger.scanFolder.mock.calls.some((call) => call[1] === 'Show (2)'),
      10_000,
    );
    // …and the root folder's scan covers the rename's other side: the gone
    // folder's contents are not lost (#647).
    await waitFor(() => h.trigger.scan.mock.calls.length > 0, 10_000);
    expect(h.trigger.scan).toHaveBeenCalledWith(ROOT_ID);
    // The folder that is there now stays watched from its new name: a
    // change below it is noticed.
    await nap(150);
    await writeFile(join(dir, 'Show (2)', 'Season 01', 'Show - S01E04.mkv'), 'x');
    await waitFor(
      () => h.trigger.scanFolder.mock.calls.some((call) => call[1] === 'Show (2)/Season 01'),
      10_000,
    );
  }, 20_000);

  it('checks a changed path once until the folder is quiet', async () => {
    // The review's count: one 3 GB copy made about 22,000 lstat calls
    // through the gate. One check per path until the folder is quiet is
    // enough — a copy that names one file thousands of times gets one
    // check per quiet window, not one per event.
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await realHarness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await nap(SETTLE_MS);
    await h.watcher.setEnabled(true);
    const afterEnable = h.gateRuns.count;
    const file = join(dir, 'Show', 'e01.mkv');
    for (let i = 0; i < 30; i += 1) {
      await writeFile(file, 'x');
    }
    await waitFor(() => h.trigger.scanFolder.mock.calls.length > 0, 10_000);
    await nap(200);
    // The window's checks: one per path, plus the folder's own checks at
    // the quiet's end — bounded, never one per event.
    expect(h.gateRuns.count - afterEnable).toBeLessThanOrEqual(9);
  }, 20_000);
});