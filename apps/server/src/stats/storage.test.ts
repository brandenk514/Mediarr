import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_STORAGE_DTO, type StorageFolderReason } from '@mediarr/shared';
import { createFsGate, type FsGate } from '../media-files/fs-gate.js';
import {
  createStorageCollector,
  usageToStats,
  type StorageFolderStats,
  type StorageRootFolder,
} from './storage.js';

/**
 * The storage collector (#513) at its seams: the root-folder listing and the
 * statfs probe are injected, so grouping and the reason codes run without a
 * live filesystem — the same fake-seam pattern the save-time probe's tests
 * use. The bounding is the shared filesystem gate's (#604): the tests drive
 * a real gate with a short budget, which is how the wiring drives it, and
 * prove a page of stuck folders can never take more than the gate's share
 * of the threads. The default probe gets a short real-directory pass of its
 * own: the `df` arithmetic and the state mapping only prove themselves
 * against an actual directory.
 */

const TV: StorageRootFolder = { moduleId: 'tv', path: '/media/tv' };
const MOVIES: StorageRootFolder = { moduleId: 'movies', path: '/media/movies' };
const MUSIC: StorageRootFolder = { moduleId: 'music', path: '/media/music' };

/** A device-sized reading; `overrides` lets one test bend a figure. */
function folderStats(dev: number, overrides: Partial<StorageFolderStats> = {}): StorageFolderStats {
  return { dev, totalBytes: 1_000_000, usedBytes: 400_000, availableBytes: 600_000, ...overrides };
}

/** A probe answering one reading for every path, recording what it measured. */
function answeringProbe(stats: StorageFolderStats) {
  const probed: string[] = [];
  return {
    probed,
    probe: async (path: string): Promise<StorageFolderStats> => {
      probed.push(path);
      return stats;
    },
  };
}

function collector(options: {
  folders?: StorageRootFolder[];
  probe?: (path: string) => Promise<StorageFolderStats>;
  gate?: FsGate;
  timeoutMs?: number;
} = {}) {
  return createStorageCollector({
    listRootFolders: async () => options.folders ?? [],
    probeFolder: options.probe,
    // A real gate with a short budget: the collector's bounding IS the
    // gate's (#604), and the tests drive it the way the wiring does.
    gate: options.gate ?? createFsGate({ timeoutMs: options.timeoutMs ?? 1_000 }),
  });
}

describe('grouping root folders by filesystem (#513)', () => {
  it('answers one entry listing both folders of a shared filesystem', async () => {
    const { probe, probed } = answeringProbe(folderStats(64771));
    const result = await collector({ folders: [TV, MOVIES], probe }).stats();
    // Both paths were measured; the response counts the disk once.
    expect(probed).toEqual(['/media/tv', '/media/movies']);
    expect(result).toEqual({
      filesystems: [
        {
          totalBytes: 1_000_000,
          usedBytes: 400_000,
          availableBytes: 600_000,
          // Folders are ordered by path, so the section never reshuffles.
          rootFolders: [
            { path: '/media/movies', moduleId: 'movies' },
            { path: '/media/tv', moduleId: 'tv' },
          ],
        },
      ],
      unavailable: [],
    });
    expect(SYSTEM_STORAGE_DTO.parse(result)).toEqual(result);
  });

  it('keeps devices apart, filesystems ordered by their first folder', async () => {
    const probe = async (path: string): Promise<StorageFolderStats> =>
      path === '/media/tv'
        ? folderStats(64771, { totalBytes: 2_000_000 })
        : folderStats(64772);
    const result = await collector({ folders: [TV, MUSIC], probe }).stats();
    expect(result).toEqual({
      filesystems: [
        {
          totalBytes: 1_000_000,
          usedBytes: 400_000,
          availableBytes: 600_000,
          rootFolders: [{ path: '/media/music', moduleId: 'music' }],
        },
        {
          totalBytes: 2_000_000,
          usedBytes: 400_000,
          availableBytes: 600_000,
          rootFolders: [{ path: '/media/tv', moduleId: 'tv' }],
        },
      ],
      unavailable: [],
    });
  });
});

describe('reason codes for folders that cannot be measured (#513)', () => {
  it.each<[string | null, StorageFolderReason]>([
    ['ENOENT', 'not_found'],
    ['ENOTDIR', 'not_found'],
    ['ELOOP', 'not_found'],
    ['ESTALE', 'io_error'],
    ['ENODEV', 'io_error'],
    ['EACCES', 'no_permission'],
    ['EPERM', 'no_permission'],
    ['EIO', 'io_error'],
    [null, 'io_error'],
  ])(
    'maps %s to the root-folder state "%s" — the monitor\'s own answer — and leaves the other folders reporting',
    async (errno, reason) => {
      // The codes are the root-folder states (#604) minus the reachable
      // ones, and the mapping is the monitor's shared `stateOfError`: one
      // vocabulary for one problem, so the settings list and this section
      // never answer differently for the same folder.
      const probe = async (path: string): Promise<StorageFolderStats> => {
        if (path === '/media/tv') {
          throw errno === null
            ? new Error('no code on this one')
            : Object.assign(new Error('statfs failed'), { code: errno });
        }
        return folderStats(64771);
      };
      const result = await collector({ folders: [TV, MOVIES], probe }).stats();
      expect(result.filesystems).toHaveLength(1);
      expect(result.filesystems[0]?.rootFolders).toEqual([
        { path: '/media/movies', moduleId: 'movies' },
      ]);
      expect(result.unavailable).toEqual([{ path: '/media/tv', moduleId: 'tv', reason }]);
    },
  );

  it('fails the whole reading when the root-folder listing itself faults', async () => {
    // Consistency with #266: one failing source fails the reading — only the
    // per-folder faults degrade, the database's answer does not.
    const svc = createStorageCollector({
      gate: createFsGate(),
      listRootFolders: async () => {
        throw new Error('db down');
      },
    });
    await expect(svc.stats()).rejects.toThrow('db down');
  });

  it('answers empty sections with no root folders configured', async () => {
    const result = await collector().stats();
    expect(result).toEqual({ filesystems: [], unavailable: [] });
    expect(SYSTEM_STORAGE_DTO.parse(result)).toEqual(result);
  });
});

describe('bounded checks through the shared gate (#513, #604)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A probe whose checks stay pending until the test settles them. */
  function hangingProbe() {
    const finish = new Map<string, (stats: StorageFolderStats) => void>();
    const probe = vi.fn(
      (path: string) =>
        new Promise<StorageFolderStats>((resolve) => {
          finish.set(path, resolve);
        }),
    );
    return { probe, finish };
  }

  it('answers unresponsive when a check never returns, and never re-checks the path', async () => {
    const { probe, finish } = hangingProbe();
    const svc = collector({ folders: [TV], probe, timeoutMs: 1_000 });

    const first = svc.stats();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toEqual({
      filesystems: [],
      unavailable: [{ path: '/media/tv', moduleId: 'tv', reason: 'unresponsive' }],
    });
    expect(probe).toHaveBeenCalledTimes(1);

    // The check is still pinned: the gate holds the folder overdue and
    // answers the next reading at once — and without starting a second
    // check.
    await expect(svc.stats()).resolves.toMatchObject({
      unavailable: [{ path: '/media/tv', reason: 'unresponsive' }],
    });
    expect(probe).toHaveBeenCalledTimes(1);

    // When the mount finally answers, the gate releases the folder and the
    // next reading starts a fresh one — bounded like any other.
    finish.get('/media/tv')?.(folderStats(64771));
    await vi.advanceTimersByTimeAsync(0);
    const third = svc.stats();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(2);
    finish.get('/media/tv')?.(folderStats(64771));
    await expect(third).resolves.toMatchObject({
      filesystems: [{ rootFolders: [{ path: '/media/tv', moduleId: 'tv' }] }],
    });
    expect(probe).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('lets the gate cap the fan-out — stuck folders answer unknown, not unbounded probes', async () => {
    const { probe, finish } = hangingProbe();
    // A gate that hands out one thread at a time: the first stuck folder
    // pins it, and the rest are refused at once — nothing known about them,
    // which is `unknown`, the monitor's code for a check kept from it by
    // other folders that do not answer (#604). This is the review's case:
    // eight root folders on an offline network drive used to take every
    // thread the server had; now the fan-out is the gate's share.
    const gate = createFsGate({ timeoutMs: 1_000, maxRunning: 1, keptForImports: 0 });
    const svc = createStorageCollector({
      listRootFolders: async () => [TV, MOVIES, MUSIC],
      probeFolder: probe,
      gate,
    });

    const reading = svc.stats();
    await vi.advanceTimersByTimeAsync(0);
    // One probe was started — the gate's share — the other two never
    // touched the filesystem.
    expect(probe).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(reading).resolves.toEqual({
      filesystems: [],
      unavailable: [
        // Sorted by path: the refused folders answer `unknown`, the one
        // whose check is pinned answers `unresponsive`.
        { path: '/media/movies', moduleId: 'movies', reason: 'unknown' },
        { path: '/media/music', moduleId: 'music', reason: 'unknown' },
        { path: '/media/tv', moduleId: 'tv', reason: 'unresponsive' },
      ],
    });
    expect(probe).toHaveBeenCalledTimes(1);

    // The mount answers: the gate releases the folder for the next reading,
    // and nothing is left pending.
    finish.get('/media/tv')?.(folderStats(64771));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('queues a reader that overlaps a live check — one thread per folder at a time', async () => {
    const { probe, finish } = hangingProbe();
    const svc = collector({ folders: [TV], probe, timeoutMs: 1_000 });
    const first = svc.stats();
    await vi.advanceTimersByTimeAsync(0);
    const second = svc.stats();
    await vi.advanceTimersByTimeAsync(0);
    // The gate gives the folder one thread at a time: the overlapping
    // reader waits for the live check instead of probing the path a second
    // time at once (#604).
    expect(probe).toHaveBeenCalledTimes(1);

    finish.get('/media/tv')?.(folderStats(64771));
    await vi.advanceTimersByTimeAsync(0);
    // The first check answered; the queued one now runs, and answers the
    // same reading to both.
    expect(probe).toHaveBeenCalledTimes(2);
    finish.get('/media/tv')?.(folderStats(64771));
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(a.filesystems[0]?.rootFolders).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('answers a late reader at once while the overdue check is still pinned', async () => {
    const { probe, finish } = hangingProbe();
    const svc = collector({ folders: [TV], probe, timeoutMs: 1_000 });
    const first = svc.stats();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toMatchObject({
      unavailable: [{ reason: 'unresponsive' }],
    });
    // The budget ended and the check is still pinned: a reader that joins
    // now must not wait a fresh timeout for it.
    const late = svc.stats();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(late).resolves.toMatchObject({
      unavailable: [{ reason: 'unresponsive' }],
    });
    expect(probe).toHaveBeenCalledTimes(1);
    finish.get('/media/tv')?.(folderStats(64771));
  });
});

describe('the statfs arithmetic (#513)', () => {
  it('falls back to bsize where the runtime does not report frsize', () => {
    // Node only reports frsize since 26.1, and package.json allows Node
    // 24: there the field is undefined, and without the fallback every
    // figure is NaN — which arrives as null and does not fit the DTO.
    const stats = usageToStats(64_771, { blocks: 100, bfree: 40, bavail: 30, bsize: 4096 });
    expect(stats).toEqual({
      dev: 64_771,
      totalBytes: 409_600,
      usedBytes: 245_760,
      availableBytes: 122_880,
    });
  });

  it('prefers frsize where it is reported', () => {
    const stats = usageToStats(64_771, {
      blocks: 100,
      bfree: 40,
      bavail: 30,
      bsize: 4096,
      frsize: 8192,
    });
    expect(stats.totalBytes).toBe(819_200);
    expect(stats.usedBytes).toBe(491_520);
    expect(stats.availableBytes).toBe(245_760);
  });
});

describe('the default probe against a real directory (#513)', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'mediarr-storage-'));
    dirs.push(dir);
    return dir;
  }

  it('measures a real directory with sane, ordered figures', async () => {
    const dir = await tempDir();
    const result = await collector({ folders: [{ moduleId: 'tv', path: dir }] }).stats();
    expect(result.unavailable).toEqual([]);
    const entry = result.filesystems[0];
    expect(entry?.rootFolders).toEqual([{ path: dir, moduleId: 'tv' }]);
    // The exact `df` agreement is the mediarr-testing stack's acceptance
    // check; here the invariants hold: whole filesystem, a used share, and
    // available space no bigger than the total (bavail never exceeds the
    // free blocks, let alone the whole filesystem).
    expect(entry?.totalBytes).toBeGreaterThan(0);
    expect(Number.isSafeInteger(entry?.totalBytes)).toBe(true);
    expect(entry?.usedBytes).toBeGreaterThanOrEqual(0);
    expect(entry?.availableBytes).toBeGreaterThanOrEqual(0);
    expect(entry?.availableBytes).toBeLessThanOrEqual(entry?.totalBytes ?? 0);
    expect((entry?.usedBytes ?? 0) + (entry?.availableBytes ?? 0)).toBeLessThanOrEqual(
      entry?.totalBytes ?? 0,
    );
    expect(SYSTEM_STORAGE_DTO.parse(result)).toEqual(result);
  });

  it('answers a missing path with not_found', async () => {
    const dir = await tempDir();
    const missing = join(dir, 'missing');
    const result = await collector({ folders: [{ moduleId: 'tv', path: missing }] }).stats();
    expect(result.filesystems).toEqual([]);
    expect(result.unavailable).toEqual([
      { path: missing, moduleId: 'tv', reason: 'not_found' },
    ]);
  });

  it('answers a regular file with not_a_directory — the monitor\'s answer for the same path', async () => {
    const dir = await tempDir();
    const file = join(dir, 'file.txt');
    await writeFile(file, 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    const result = await collector({ folders: [{ moduleId: 'tv', path: file }] }).stats();
    expect(result.filesystems).toEqual([]);
    expect(result.unavailable).toEqual([
      { path: file, moduleId: 'tv', reason: 'not_a_directory' },
    ]);
  });
});
