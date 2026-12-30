import { JOB_NAMES } from '@mediarr/queue';
import type { LibraryScanSettings } from '@mediarr/shared';
import { describe, expect, it, vi } from 'vitest';
import type { RootFolderStore } from '../root-folders/store.js';
import {
  LIBRARY_SCAN_SCHEDULER_ID,
  runLibraryScanSweep,
  scheduleToRepeat,
  syncLibraryScanSchedule,
  type LibraryScanSchedulerQueue,
} from './schedule.js';

/**
 * The scheduled scan's logic (#647) against a fake queue and fake stores —
 * the injectable-deps posture of the backup schedule's #570.
 */

/** The fake queue the sync is tested against: it records every call. */
function fakeQueue() {
  const upserts: Array<{
    id: string;
    repeat: { pattern: string } | { every: number };
    template: {
      name?: string;
      data?: unknown;
      opts?: { removeOnComplete?: boolean; removeOnFail?: boolean };
    };
  }> = [];
  const removes: string[] = [];
  const queue: LibraryScanSchedulerQueue = {
    async upsertJobScheduler(id, repeat, template) {
      upserts.push({ id, repeat, template });
      return {};
    },
    async removeJobScheduler(id) {
      removes.push(id);
      return {};
    },
  };
  return { queue, upserts, removes };
}

function settings(overrides: Partial<LibraryScanSettings['schedule']> = {}): LibraryScanSettings {
  return {
    schedule: { enabled: true, frequency: 'daily', time: '04:00', dayOfWeek: 0, ...overrides },
    watch: { enabled: true },
  };
}

function rootFolders(ids: string[]): Pick<RootFolderStore, 'list'> {
  return {
    list: async () =>
      ids.map((id) => ({
        id,
        moduleId: 'tv' as const,
        path: `/media/${id}`,
        createdAt: new Date('2026-12-27T00:00:00Z'),
      })),
  };
}

describe('scheduleToRepeat (#647)', () => {
  it('turns the daily and weekly schedules into a cron pattern', () => {
    // Minute hour day-of-month month day-of-week. The pattern carries no
    // timezone: cron-parser reads it in the server's clock, the way the
    // backup schedule's does (#570).
    expect(scheduleToRepeat(settings().schedule)).toEqual({ pattern: '0 4 * * *' });
    expect(
      scheduleToRepeat(settings({ frequency: 'weekly', time: '23:05', dayOfWeek: 2 }).schedule),
    ).toEqual({ pattern: '5 23 * * 2' });
  });

  it('runs every12hours on an interval, and its time does not apply', () => {
    expect(
      scheduleToRepeat(settings({ frequency: 'every12hours', time: '04:00' }).schedule),
    ).toEqual({ every: 12 * 60 * 60 * 1000 });
  });
});

describe('syncLibraryScanSchedule (#647)', () => {
  it('upserts the sweep scheduler for an enabled schedule', async () => {
    const { queue, upserts, removes } = fakeQueue();
    await syncLibraryScanSchedule(queue, settings());
    expect(removes).toEqual([]);
    expect(LIBRARY_SCAN_SCHEDULER_ID).toBe(JOB_NAMES.libraryScanSweep);
    expect(upserts).toEqual([
      {
        id: JOB_NAMES.libraryScanSweep,
        repeat: { pattern: '0 4 * * *' },
        template: {
          name: JOB_NAMES.libraryScanSweep,
          data: {},
          opts: { removeOnComplete: true, removeOnFail: true },
        },
      },
    ]);
  });

  it('replaces a pending slot on every re-apply', async () => {
    // The settings row is the source of truth: each write upserts, so a slot
    // under the old pattern cannot fire after the schedule changed (#570).
    const { queue, upserts } = fakeQueue();
    await syncLibraryScanSchedule(queue, settings());
    await syncLibraryScanSchedule(
      queue,
      settings({ frequency: 'weekly', time: '02:30', dayOfWeek: 6 }),
    );
    expect(upserts).toHaveLength(2);
    expect(upserts[1]?.repeat).toEqual({ pattern: '30 2 * * 6' });
  });

  it('removes the scheduler when the schedule is off — manual only', async () => {
    const { queue, upserts, removes } = fakeQueue();
    await syncLibraryScanSchedule(queue, settings({ enabled: false }));
    expect(upserts).toEqual([]);
    expect(removes).toEqual([LIBRARY_SCAN_SCHEDULER_ID]);
  });
});

describe('runLibraryScanSweep (#647)', () => {
  it('asks for a scan of every root folder', async () => {
    const trigger = { scan: vi.fn(async (rootFolderId: string) => `job-${rootFolderId}`) };
    const logger = { info: vi.fn(), warn: vi.fn() };
    const summary = await runLibraryScanSweep({
      rootFolders: rootFolders(['a', 'b', 'c']),
      trigger,
      logger,
    });
    expect(summary).toEqual({ folders: 3, failed: 0 });
    expect(trigger.scan.mock.calls).toEqual([['a'], ['b'], ['c']]);
    expect(logger.info).toHaveBeenCalledWith(
      { folders: 3, failed: 0 },
      'Scheduled library scan started for every root folder',
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('logs a folder it could not queue and still scans the rest', async () => {
    const trigger = {
      scan: vi.fn(async (rootFolderId: string) => {
        if (rootFolderId === 'b') {
          throw new Error('queue down');
        }
        return `job-${rootFolderId}`;
      }),
    };
    const logger = { info: vi.fn(), warn: vi.fn() };
    const summary = await runLibraryScanSweep({
      rootFolders: rootFolders(['a', 'b', 'c']),
      trigger,
      logger,
    });
    expect(summary).toEqual({ folders: 3, failed: 1 });
    expect(trigger.scan).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenCalledWith(
      { rootFolderId: 'b' },
      'Scheduled library scan could not be queued',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      { folders: 3, failed: 1 },
      'Scheduled library scan only partly started',
    );
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('sweeps nothing when there are no root folders', async () => {
    const trigger = { scan: vi.fn() };
    const logger = { info: vi.fn(), warn: vi.fn() };
    await expect(
      runLibraryScanSweep({ rootFolders: rootFolders([]), trigger, logger }),
    ).resolves.toEqual({ folders: 0, failed: 0 });
    expect(trigger.scan).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledOnce();
  });
});