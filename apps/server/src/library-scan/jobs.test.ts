import { describe, expect, it, vi } from 'vitest';
import {
  createLibraryScanTrigger,
  resumeLibraryScans,
  runLibraryScan,
  type LibraryScanEnqueue,
} from './jobs.js';
import type { ScanRequest, ScanResult } from './scanner.js';
import type { LibraryScanRow } from './store.js';
import { ScanAborted } from './walk.js';

const COUNTS = { files: 1, added: 0, changed: 0, moved: 0, restored: 0, missing: 0, unreadable: 0 };

function fakeQueue() {
  const added: Array<{ request: ScanRequest; id: string }> = [];
  const enqueue: LibraryScanEnqueue = async (_name, request, { deduplication }) => {
    added.push({ request, id: deduplication.id });
    return 'job';
  };
  return { added, enqueue };
}

describe('library scan trigger', () => {
  it('collapses the same request only', async () => {
    const { added, enqueue } = fakeQueue();
    const trigger = createLibraryScanTrigger(enqueue);
    await trigger.scan('a');
    await trigger.scan('a');
    await trigger.scan('b');
    await trigger.scanFolder('a', 'Show/S01');
    await trigger.scanFolder('a', 'Show/S02');
    // Must not be lost in a plain scan that is still waiting.
    await trigger.confirmMissing('a', 12);
    expect(added[0]!.id).toBe(added[1]!.id);
    expect(new Set(added.map(({ id }) => id)).size).toBe(5);
    expect(added.at(-1)!.request).toEqual({ rootFolderId: 'a', confirmedMissing: 12 });
  });
});

describe('runLibraryScan', () => {
  async function run(request: ScanRequest, scan: () => Promise<ScanResult | null>) {
    const logger = { info: vi.fn(), warn: vi.fn() };
    const trigger = {
      scan: vi.fn(async () => 'job'),
      scanFolder: vi.fn(async () => 'job'),
      confirmMissing: vi.fn(async () => 'job'),
    };
    await runLibraryScan(request, {
      scanner: { scan },
      trigger,
      logger,
      signal: new AbortController().signal,
    });
    return { logger, trigger };
  }

  it('hands a folder scan that stopped over to a scan an admin can see', async () => {
    const stopped = async () => ({ reason: 'many_missing' as const, counts: COUNTS });
    expect((await run({ rootFolderId: 'a', folder: 'x' }, stopped)).trigger.scan).toHaveBeenCalledWith('a');
    const whole = await run({ rootFolderId: 'a' }, stopped);
    expect(whole.trigger.scan).not.toHaveBeenCalled();
    expect(whole.logger.warn).toHaveBeenCalledOnce();
  });

  it('ends quietly in a shutdown and for a removed root folder, and fails for the rest', async () => {
    await run({ rootFolderId: 'a' }, () => Promise.reject(new ScanAborted()));
    await run({ rootFolderId: 'a' }, async () => null);
    await expect(run({ rootFolderId: 'a' }, () => Promise.reject(new Error('x')))).rejects.toThrow('x');
  });
});

describe('a scan that a shutdown cuts off', () => {
  it('is added again with its folder and with the number an admin confirmed', async () => {
    for (const request of [
      { rootFolderId: 'a' },
      { rootFolderId: 'a', folder: 'Show/S01' },
      { rootFolderId: 'a', confirmedMissing: 40 },
    ]) {
      const { added, enqueue } = fakeQueue();
      await runLibraryScan(request, {
        scanner: { scan: () => Promise.reject(new ScanAborted()) },
        trigger: createLibraryScanTrigger(enqueue),
        logger: { info: vi.fn(), warn: vi.fn() },
        signal: new AbortController().signal,
      });
      expect(added.map((job) => job.request)).toEqual([request]);
    }
  });
});

describe('resumeLibraryScans', () => {
  const store = (statuses: Record<string, LibraryScanRow['status']>) => ({
    scans: async () =>
      Object.entries(statuses).map(([rootFolderId, status]) => ({ rootFolderId, status }) as LibraryScanRow),
  });

  it('adds anew what was waiting or running, after emptying the queue', async () => {
    const { added, enqueue } = fakeQueue();
    const obliterate = vi.fn(async () => {
      expect(added).toEqual([]);
    });
    const waiting = { rootFolderId: 'b', confirmedMissing: 3 };
    const queue = { getJobs: async () => [{ data: waiting }], obliterate };
    expect(await resumeLibraryScans(store({ a: 'running', c: 'stopped' }), queue, enqueue)).toBe(2);
    expect(obliterate).toHaveBeenCalledOnce();
    expect(added.map(({ request }) => request)).toEqual([waiting, { rootFolderId: 'a' }]);
  });

  it('does not scan a root folder twice when its request is still in the queue', async () => {
    const { added, enqueue } = fakeQueue();
    const confirmed = { rootFolderId: 'a', confirmedMissing: 3 };
    const folder = { rootFolderId: 'b', folder: 'Show' };
    const queue = {
      getJobs: async () => [{ data: confirmed }, { data: folder }],
      obliterate: async () => undefined,
    };
    await resumeLibraryScans(store({ a: 'running', b: 'running' }), queue, enqueue);
    expect(added.map(({ request }) => request)).toEqual([confirmed, folder, { rootFolderId: 'b' }]);
  });

  it('leaves the queue alone when nothing was cut off', async () => {
    const queue = { getJobs: async () => [], obliterate: vi.fn() };
    expect(await resumeLibraryScans(store({ a: 'completed' }), queue, fakeQueue().enqueue)).toBe(0);
    expect(queue.obliterate).not.toHaveBeenCalled();
  });
});
