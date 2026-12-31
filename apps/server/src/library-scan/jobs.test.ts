import { describe, expect, it, vi } from 'vitest';
import {
  createLibraryScanControl,
  createLibraryScanTrigger,
  resumeLibraryScans,
  runLibraryScan,
  type LibraryScanEnqueue,
} from './jobs.js';
import { STOPPED_BY_ADMIN, type ScanRequest, type ScanResult } from './scanner.js';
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

describe('library scan control (#645)', () => {
  function setup(jobs: Array<{ data: unknown; remove?: () => Promise<unknown> }> = []) {
    const removed: unknown[] = [];
    const forgetNext = vi.fn(async (_id: string) => {});
    const endCutOff = vi.fn(async (_rootFolderId: string) => {});
    const control = createLibraryScanControl({
      waiting: async () =>
        jobs.map(({ data, remove }) => ({
          data,
          remove: remove ?? (async () => removed.push(data)),
        })),
      forgetNext,
      endCutOff,
    });
    return { control, removed, forgetNext, endCutOff };
  }

  /** Runs until it is stopped, and answers why it was. */
  const untilStopped = (signal: AbortSignal) =>
    new Promise<unknown>((resolve) =>
      signal.addEventListener('abort', () => resolve(signal.reason)),
    );

  it('shows the progress of a whole scan while it runs', async () => {
    const { control } = setup();
    await control.track({ rootFolderId: 'a' }, async (_signal, onProgress) => {
      expect(control.running()?.progress).toEqual({ checked: 0, total: null });
      onProgress({ checked: 3, total: 9 });
      expect(control.running()).toEqual({ rootFolderId: 'a', progress: { checked: 3, total: 9 } });
    });
    expect(control.running()).toBeNull();
    await control.track({ rootFolderId: 'a', folder: 'Show' }, async () => {
      expect(control.running()).toBeNull();
      expect(await control.stop('a')).toBe(false);
    });
  });

  it('stops the running scan of that folder, and the one asked for meanwhile', async () => {
    const { control, forgetNext } = setup();
    const trigger = fakeQueue();
    await createLibraryScanTrigger(trigger.enqueue).scan('a');
    const run = control.track({ rootFolderId: 'a' }, untilStopped);
    expect(await control.stop('b')).toBe(false);
    expect(await control.stop('a')).toBe(true);
    expect(await run).toBe(STOPPED_BY_ADMIN);
    // The very id that the queue has the next request under.
    expect(forgetNext).toHaveBeenCalledWith(trigger.added[0]!.id);
    expect(await control.stop('a')).toBe(false);
  });

  it('takes a waiting scan out of the queue, and leaves the others', async () => {
    const mine = { rootFolderId: 'a' };
    const { control, removed, endCutOff } = setup([
      // The scheduled sweep.
      { data: {} },
      { data: mine },
      { data: { rootFolderId: 'a', folder: 'Show' } },
      { data: { rootFolderId: 'b' } },
    ]);
    expect(await control.waiting()).toEqual(new Set(['a', 'b']));
    expect(await control.stop('a')).toBe(true);
    expect(removed).toEqual([mine]);
    // It may be one that a restart had cut off and added again.
    expect(endCutOff.mock.calls).toEqual([['a']]);
  });

  it('leaves the end of a running scan to the scan', async () => {
    const { control, endCutOff } = setup([{ data: { rootFolderId: 'a', confirmedMissing: 3 } }]);
    const run = control.track({ rootFolderId: 'a' }, untilStopped);
    expect(await control.stop('a')).toBe(true);
    await run;
    expect(await control.stop('c')).toBe(false);
    expect(endCutOff).not.toHaveBeenCalled();
  });

  it('stops a scan that starts while it is taken out of the queue', async () => {
    let run: Promise<unknown> | undefined;
    const { control } = setup([
      {
        data: { rootFolderId: 'a' },
        remove: async () => {
          run = control.track({ rootFolderId: 'a' }, untilStopped);
          throw new Error('locked');
        },
      },
    ]);
    expect(await control.stop('a')).toBe(true);
    expect(await run).toBe(STOPPED_BY_ADMIN);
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
