import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_STORAGE_DTO, type StorageFolderReason } from '@mediarr/shared';
import {
  createStorageCollector,
  type StorageFolderStats,
  type StorageRootFolder,
} from './storage.js';

/**
 * The storage collector (#513) at its seams: the root-folder listing and the
 * statfs probe are injected, so grouping, the reason-code table and the
 * bounded checks run without a live filesystem — the same fake-seam pattern
 * the save-time probe's tests use. The default probe gets a short real-
 * directory pass of its own: the `df` arithmetic and the errno mapping only
 * prove themselves against an actual directory.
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
  timeoutMs?: number;
} = {}) {
  return createStorageCollector({
    listRootFolders: async () => options.folders ?? [],
    probeFolder: options.probe,
    probeTimeoutMs: options.timeoutMs,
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
    ['ENOENT', 'missing'],
    ['ENOTDIR', 'missing'],
    ['ELOOP', 'missing'],
    ['ESTALE', 'unmounted'],
    ['ENODEV', 'unmounted'],
    ['EACCES', 'unreadable'],
    ['EPERM', 'unreadable'],
    ['EIO', 'error'],
    [null, 'error'],
  ])('maps %s to "%s" and leaves the other folders reporting', async (errno, reason) => {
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
    expect(result.filesystems[0]?.rootFolders).toEqual([{ path: '/media/movies', moduleId: 'movies' }]);
    expect(result.unavailable).toEqual([{ path: '/media/tv', moduleId: 'tv', reason }]);
  });

  it('fails the whole reading when the root-folder listing itself faults', async () => {
    // Consistency with #266: one failing source fails the reading — only the
    // per-folder faults degrade, the database's answer does not.
    const svc = createStorageCollector({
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

describe('bounded checks (#513)', () => {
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
    const svc = collector({ folders: [TV], probe, timeoutMs: 1000 });

    const first = svc.stats();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(first).resolves.toEqual({
      filesystems: [],
      unavailable: [{ path: '/media/tv', moduleId: 'tv', reason: 'unresponsive' }],
    });
    expect(probe).toHaveBeenCalledTimes(1);

    // The check is still pinned: the next reading answers from the expired
    // budget without waiting — and without starting a second check.
    await expect(svc.stats()).resolves.toMatchObject({
      unavailable: [{ path: '/media/tv', reason: 'unresponsive' }],
    });
    expect(probe).toHaveBeenCalledTimes(1);

    // When the mount finally answers, the stuck check settles and the next
    // reading starts a fresh one — bounded like any other.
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

  it('shares one check between readers that overlap, and one deadline between them', async () => {
    const { probe, finish } = hangingProbe();
    const svc = collector({ folders: [TV, MOVIES], probe, timeoutMs: 1000 });
    const first = svc.stats();
    const second = svc.stats();
    await vi.advanceTimersByTimeAsync(0);
    // One check per path, not one per reader.
    expect(probe).toHaveBeenCalledTimes(2);
    finish.get('/media/tv')?.(folderStats(64771));
    finish.get('/media/movies')?.(folderStats(64771));
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(a.filesystems[0]?.rootFolders).toHaveLength(2);

    // A reader that joins while the budget is still live waits out the
    // shared remainder — a check that answers within it delivers to both.
    const late = collector({ folders: [TV], probe, timeoutMs: 1000 });
    const joined = late.stats();
    await vi.advanceTimersByTimeAsync(400);
    const joiner = late.stats();
    await vi.advanceTimersByTimeAsync(200);
    finish.get('/media/tv')?.(folderStats(64772));
    await expect(joined).resolves.toMatchObject({ unavailable: [] });
    await expect(joiner).resolves.toMatchObject({ unavailable: [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('answers a joiner unresponsive once the shared deadline has passed', async () => {
    const { probe, finish } = hangingProbe();
    const svc = collector({ folders: [TV], probe, timeoutMs: 1000 });
    const first = svc.stats();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(first).resolves.toMatchObject({
      unavailable: [{ reason: 'unresponsive' }],
    });
    // The budget ended at 1000 ms; a check that joins now — a reader that
    // arrives while the mount is still pinned — must not wait a fresh
    // timeout for it.
    const late = svc.stats();
    await vi.advanceTimersByTimeAsync(5000);
    await expect(late).resolves.toMatchObject({
      unavailable: [{ reason: 'unresponsive' }],
    });
    expect(probe).toHaveBeenCalledTimes(1);
    finish.get('/media/tv')?.(folderStats(64771));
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

  it('answers a missing path with the missing reason', async () => {
    const dir = await tempDir();
    const missing = join(dir, 'missing');
    const result = await collector({ folders: [{ moduleId: 'tv', path: missing }] }).stats();
    expect(result.filesystems).toEqual([]);
    expect(result.unavailable).toEqual([{ path: missing, moduleId: 'tv', reason: 'missing' }]);
  });

  it('answers a regular file with the missing reason', async () => {
    const dir = await tempDir();
    const file = join(dir, 'file.txt');
    await writeFile(file, 'x'); // eslint-disable-line security/detect-non-literal-fs-filename -- a path inside the throwaway temp directory
    const result = await collector({ folders: [{ moduleId: 'tv', path: file }] }).stats();
    expect(result.filesystems).toEqual([]);
    expect(result.unavailable).toEqual([{ path: file, moduleId: 'tv', reason: 'missing' }]);
  });
});