/**
 * The folder watcher (issue #647): the quiet debounce, the scan-unit rules,
 * the import's own writes, the watcher exhaustion and the root-folder
 * reconcile — against a fake fs.watch and real, tiny directory trees, so the
 * walking rules are the production ones.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  options: { quietMs?: number; scanUnits?: Partial<Record<RootFolderModule, ScanUnitRule>> } = {},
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
  const watcher: LibraryFolderWatcher = createLibraryFolderWatcher({
    // The gate is a pass-through in the tests: the directory listings run
    // directly, which is all the walking rules need.
    gate: {
      run: async (_folder: string, task: () => Promise<unknown>) => task(),
    } as unknown as FsGate,
    rootFolders,
    trigger,
    logger,
    watchDirectory: factory,
    quietMs: options.quietMs ?? 25,
    ...(options.scanUnits === undefined ? {} : { scanUnits: options.scanUnits }),
  });
  openWatchers.push(watcher);
  return {
    watcher,
    watches,
    closedDirs,
    trigger,
    logger,
    setRoots(next: ScanRootFolder[]) {
      roots = next;
    },
  };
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
    expect(h.trigger.scanFolder).toHaveBeenCalledOnce();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'Slow Movie (2026)');
    // …and the root's scan follows it, covering whatever the copy left
    // above the film's folder.
    await waitFor(() => h.trigger.scan.mock.calls.length > 0);
    expect(h.trigger.scan).toHaveBeenCalledOnce();
    expect(h.trigger.scan).toHaveBeenCalledWith(ROOT_ID);
    expect(h.trigger.scanFolder.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      h.trigger.scan.mock.invocationCallOrder[0] ?? 0,
    );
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
    expect(h.trigger.scanFolder.mock.calls).toEqual([
      [ROOT_ID, 'Show A/Season 01'],
      [ROOT_ID, 'Show B/Season 01'],
    ]);
  });

  it('keeps the import’s own writes out of the watcher', async () => {
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    await mkdir(movie);
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    // The placement notes the file and its folder before the events land.
    h.watcher.noteWrite(`${movie}/The Movie (1999).mkv`);
    h.watcher.noteWrite(movie);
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
    const dir = await tempTree();
    await mkdir(join(dir, 'Show'));
    const h = await harness({ quietMs: 80 });
    h.setRoots([{ id: ROOT_ID, moduleId: 'tv', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watches.get(join(dir, 'Show'))?.emit('Show - S01E01.mkv');
    h.watcher.noteWrite(`${join(dir, 'Show')}/Show - S01E01.mkv`);
    await settle();
    expect(h.trigger.scanFolder).not.toHaveBeenCalled();
    expect(h.trigger.scan).not.toHaveBeenCalled();
  });

  it('watches a folder the import created even though the import scans it', async () => {
    const dir = await tempTree();
    const movie = join(dir, 'The Movie (1999)');
    await mkdir(movie);
    const h = await harness();
    h.setRoots([{ id: ROOT_ID, moduleId: 'movies', path: dir }]);
    await h.watcher.setEnabled(true);
    h.watcher.noteWrite(`${movie}/The Movie (1999).mkv`);
    h.watcher.noteWrite(movie);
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
    // A second exhaustion says nothing again — one warning per watcher.
    h.watches.get(dir)?.fail(errno('EMFILE'));
    expect(h.logger.warn).toHaveBeenCalledOnce();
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
    expect(h.trigger.scan).toHaveBeenCalledWith(ROOT_ID);
    expect(h.watches.has(join(dir, 'New Show'))).toBe(true);
    expect(h.watches.has(join(dir, 'New Show', 'Season 01'))).toBe(true);
    // Changes below the new folder reach the watcher from then on.
    h.watches.get(join(dir, 'New Show', 'Season 01'))?.emit('e01.mkv');
    await settle();
    expect(h.trigger.scanFolder).toHaveBeenCalledWith(ROOT_ID, 'New Show/Season 01');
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
});