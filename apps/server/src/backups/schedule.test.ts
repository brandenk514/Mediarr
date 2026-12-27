import { describe, expect, it, vi } from 'vitest';
import { JOB_NAMES } from '@mediarr/queue';
import { DEFAULT_BACKUP_SCHEDULE, type BackupSchedule } from '@mediarr/shared';
import {
  BACKUP_SCHEDULER_ID,
  bootBackupSchedule,
  latestSlotAtOrBefore,
  missedScheduledSlot,
  scheduleToCronPattern,
  syncBackupSchedule,
  type BackupSchedulerQueue,
  type BootBackupScheduleDeps,
} from './schedule.js';
import type { BackupScheduleStore } from './settings.js';

/**
 * The schedule logic (#570) is pure and the queue side is a fake: the
 * BullMQ scheduler itself is covered by its own contract (an upsert
 * replaces the pending slot, a removal takes it away), and what Mediarr
 * owns is the pattern it builds, the slots it compares against, and the
 * calls it makes.
 *
 * Slot times are built from local Date components, so the tests are
 * timezone-independent — the same clock cron-parser reads the pattern in.
 */
function schedule(over: Partial<BackupSchedule> = {}): BackupSchedule {
  return { ...DEFAULT_BACKUP_SCHEDULE, enabled: true, ...over };
}

/** A local wall-clock time — the clock the settings' HH:MM means (#570). */
function local(y: number, month: number, day: number, hour: number, minute: number): Date {
  return new Date(y, month, day, hour, minute, 0, 0);
}

function fakeQueue() {
  return {
    upsertJobScheduler: vi.fn(async () => undefined),
    removeJobScheduler: vi.fn(async () => true),
  };
}

function fakeStore(
  over: { stored?: BackupSchedule; lastRun?: string | null; changedAt?: string | null } = {},
) {
  const stored = over.stored ?? schedule();
  const store: BackupScheduleStore = {
    getSchedule: vi.fn(async () => stored),
    getStoredSchedule: vi.fn(async () => stored),
    getScheduleChangedAt: vi.fn(async () => over.changedAt ?? null),
    setSchedule: vi.fn(async () => undefined),
    getLastScheduledRun: vi.fn(async () => over.lastRun ?? null),
    setLastScheduledRun: vi.fn(async () => undefined),
  };
  return store;
}

describe('scheduleToCronPattern (#570)', () => {
  it('builds the 5-field cron pattern the settings mean', () => {
    expect(scheduleToCronPattern(schedule({ frequency: 'daily', time: '03:00' }))).toBe(
      '0 3 * * *',
    );
    expect(scheduleToCronPattern(schedule({ frequency: 'daily', time: '00:00' }))).toBe(
      '0 0 * * *',
    );
    // 0 = Sunday … 6 = Saturday, cron numbering (#570 DTO).
    expect(
      scheduleToCronPattern(schedule({ frequency: 'weekly', time: '23:45', dayOfWeek: 0 })),
    ).toBe('45 23 * * 0');
    expect(
      scheduleToCronPattern(schedule({ frequency: 'weekly', time: '05:07', dayOfWeek: 6 })),
    ).toBe('7 5 * * 6');
  });

  it('names the scheduler after the job, like every other scheduler', () => {
    // The id is stable in Redis: renaming it would orphan the old scheduler.
    expect(BACKUP_SCHEDULER_ID).toBe(JOB_NAMES.backupCreate);
    expect(BACKUP_SCHEDULER_ID).toBe('backup.create');
  });
});

describe('latestSlotAtOrBefore (#570)', () => {
  it('finds today\'s slot once it has come, yesterday\'s before it', () => {
    const daily = schedule({ frequency: 'daily', time: '03:00' });
    expect(latestSlotAtOrBefore(daily, local(2026, 11, 26, 9, 0))?.getTime()).toBe(
      local(2026, 11, 26, 3, 0).getTime(),
    );
    expect(latestSlotAtOrBefore(daily, local(2026, 11, 26, 2, 59))?.getTime()).toBe(
      local(2026, 11, 25, 3, 0).getTime(),
    );
    // Exactly at the slot counts as the slot.
    expect(latestSlotAtOrBefore(daily, local(2026, 11, 26, 3, 0))?.getTime()).toBe(
      local(2026, 11, 26, 3, 0).getTime(),
    );
  });

  it('finds the matching weekday for a weekly schedule, within seven days', () => {
    // 2026-12-26 is a Saturday; day 6 is Saturday in cron numbering.
    const weekly = schedule({ frequency: 'weekly', time: '03:00', dayOfWeek: 6 });
    expect(latestSlotAtOrBefore(weekly, local(2026, 11, 26, 9, 0))?.getTime()).toBe(
      local(2026, 11, 26, 3, 0).getTime(),
    );
    // Before the slot: the previous week's.
    expect(latestSlotAtOrBefore(weekly, local(2026, 11, 26, 2, 0))?.getTime()).toBe(
      local(2026, 11, 19, 3, 0).getTime(),
    );
    // A different weekday walks back to the most recent match, never past
    // seven days: 2026-12-26 is a Saturday (cron day 6), so the most recent
    // Friday (day 5) slot was the 25th at 03:00 — one day back.
    const friday = schedule({ frequency: 'weekly', time: '03:00', dayOfWeek: 5 });
    const slot = latestSlotAtOrBefore(friday, local(2026, 11, 26, 9, 0));
    expect(slot?.getTime()).toBe(local(2026, 11, 25, 3, 0).getTime());
    expect(slot?.getDay()).toBe(5);
  });
});

describe('missedScheduledSlot (#570)', () => {
  it('is true only when a slot came due after the last run finished', () => {
    const daily = schedule({ frequency: 'daily', time: '03:00' });
    const now = local(2026, 11, 26, 9, 0);
    // Yesterday's run finished after yesterday's slot; today's slot has
    // since come due — Mediarr was off at it (#570 acceptance).
    expect(missedScheduledSlot(daily, local(2026, 11, 25, 3, 30).toISOString(), now)).toBe(true);
    // Today's run already happened: nothing was missed.
    expect(missedScheduledSlot(daily, local(2026, 11, 26, 3, 30).toISOString(), now)).toBe(false);
    // Before today's slot and after yesterday's: nothing due since.
    expect(missedScheduledSlot(daily, local(2026, 11, 26, 2, 0).toISOString(), local(2026, 11, 26, 2, 30))).toBe(false);
    // An unreadable marker reads as "no catch-up".
    expect(missedScheduledSlot(daily, 'not-a-date', now)).toBe(false);
  });
});

describe('syncBackupSchedule (#570)', () => {
  it('upserts the cron scheduler with the scheduled origin for an enabled schedule', async () => {
    const queue = fakeQueue();
    await syncBackupSchedule(queue as unknown as BackupSchedulerQueue, schedule({ time: '04:30' }));
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(
      BACKUP_SCHEDULER_ID,
      { pattern: '30 4 * * *' },
      {
        name: JOB_NAMES.backupCreate,
        data: { origin: 'scheduled' },
        opts: { removeOnComplete: true, removeOnFail: true },
      },
    );
    expect(queue.removeJobScheduler).not.toHaveBeenCalled();
  });

  it('removes the scheduler — old slot and all — for a disabled schedule', async () => {
    const queue = fakeQueue();
    await syncBackupSchedule(
      queue as unknown as BackupSchedulerQueue,
      schedule({ enabled: false }),
    );
    // BullMQ's removal takes the pending delayed job with it (#570
    // acceptance: no old schedule survives a disable, in Redis or after a
    // restart — the boot reconciles from the settings row every time).
    expect(queue.removeJobScheduler).toHaveBeenCalledWith(BACKUP_SCHEDULER_ID);
    expect(queue.upsertJobScheduler).not.toHaveBeenCalled();
  });
});

describe('bootBackupSchedule (#570)', () => {
  function boot(
    store: BackupScheduleStore,
    over: {
      enqueue?: BootBackupScheduleDeps['enqueueJob'];
      sync?: BootBackupScheduleDeps['sync'];
      now?: Date;
    } = {},
  ) {
    const synced: BackupSchedule[] = [];
    const enqueue = over.enqueue ?? vi.fn(async () => 'job-1');
    const sync =
      over.sync ??
      vi.fn(async (scheduled: BackupSchedule) => {
        synced.push(scheduled);
      });
    const info = vi.fn();
    const warn = vi.fn();
    const run = () =>
      bootBackupSchedule({
        store,
        sync,
        enqueueJob: enqueue,
        now: () => over.now ?? local(2026, 11, 26, 9, 0),
        logger: { info, warn },
      });
    return { run, synced, enqueue, info, warn };
  }

  it('reconciles the scheduler and queues one catch-up for a missed slot', async () => {
    // The last scheduled run finished yesterday at 04:00; today's 03:00 slot
    // came due while Mediarr was off.
    const storedSchedule = schedule({ frequency: 'daily', time: '03:00' });
    const store = fakeStore({
      stored: storedSchedule,
      lastRun: local(2026, 11, 25, 4, 0).toISOString(),
    });
    const { run, synced, enqueue, info } = boot(store);
    await run();
    expect(synced).toEqual([storedSchedule]);
    // The catch-up reuses the manual trigger's fixed job id, so it collapses
    // into a pending manual backup instead of queueing a second dump.
    expect(enqueue).toHaveBeenCalledWith(
      JOB_NAMES.backupCreate,
      { origin: 'scheduled' },
      { jobId: 'mediarr-backup-create', removeOnComplete: true, removeOnFail: true },
    );
    expect(info).toHaveBeenCalledWith(
      'Queued a catch-up backup: a scheduled slot came due while Mediarr was off',
    );
  });

  it('queues nothing when the schedule is off, never ran, or is not missed', async () => {
    const offStore = fakeStore({ stored: schedule({ enabled: false }) });
    const off = boot(offStore);
    await off.run();
    expect(off.enqueue).not.toHaveBeenCalled();
    // The scheduler is still reconciled (a removal), and a disabled schedule
    // is not even asked about its markers.
    expect(off.synced).toHaveLength(1);
    expect(offStore.getLastScheduledRun).not.toHaveBeenCalled();
    expect(offStore.getScheduleChangedAt).not.toHaveBeenCalled();

    const neverRan = boot(fakeStore({ lastRun: null }));
    await neverRan.run();
    // Neither marker is stored: no evidence of a run OR of a turn-on to
    // compare a slot against, so nothing is queued — the schedule's next
    // slot comes. A real turn-on stamps the change marker (#570 review),
    // which is what makes the never-ran catch-up below fire.
    expect(neverRan.enqueue).not.toHaveBeenCalled();

    const notMissed = boot(
      fakeStore({
        stored: schedule({ frequency: 'daily', time: '03:00' }),
        lastRun: local(2026, 11, 26, 3, 30).toISOString(),
      }),
    );
    await notMissed.run();
    expect(notMissed.enqueue).not.toHaveBeenCalled();
  });

  it('queues the first catch-up for a schedule that never ran (#570 review)', async () => {
    // The install was turned on for 03:00 two days ago on a machine that
    // is off at night: the slot came due while Mediarr was off, and no
    // scheduled run ever finished. The turn-on marker is the floor, so
    // #570's "one backup after the start" holds — the first backup is not
    // lost forever slot after slot.
    const storedSchedule = schedule({ frequency: 'daily', time: '03:00' });
    const store = fakeStore({
      stored: storedSchedule,
      lastRun: null,
      changedAt: local(2026, 11, 24, 10, 0).toISOString(),
    });
    const { run, enqueue, info } = boot(store);
    await run();
    expect(enqueue).toHaveBeenCalledWith(
      JOB_NAMES.backupCreate,
      { origin: 'scheduled' },
      { jobId: 'mediarr-backup-create', removeOnComplete: true, removeOnFail: true },
    );
    expect(info).toHaveBeenCalledWith(
      'Queued a catch-up backup: a scheduled slot came due while Mediarr was off',
    );
  });

  it('measures the missed slot from the later marker, not the earlier one', async () => {
    // The schedule was re-timed to 01:00 today at 10:00 — an hour already
    // past. The old 23:00 schedule ran yesterday at 23:00. Today's 01:00
    // slot predates the change, so it is not one THIS schedule missed: no
    // spurious catch-up, and the scheduler's next 01:00 slot comes.
    const store = fakeStore({
      stored: schedule({ frequency: 'daily', time: '01:00' }),
      lastRun: local(2026, 11, 25, 23, 0).toISOString(),
      changedAt: local(2026, 11, 26, 10, 0).toISOString(),
    });
    const { run, enqueue } = boot(store, { now: local(2026, 11, 26, 12, 0) });
    await run();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('lets a newer scheduled run outweigh an old change marker', async () => {
    // Turned on ten days ago and ran yesterday at 04:00: the floor is the
    // run — the later marker — so today's 03:00 slot, missed while off,
    // still catches up.
    const store = fakeStore({
      stored: schedule({ frequency: 'daily', time: '03:00' }),
      lastRun: local(2026, 11, 25, 4, 0).toISOString(),
      changedAt: local(2026, 11, 16, 8, 0).toISOString(),
    });
    const { run, enqueue } = boot(store);
    await run();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('survives a sync that is down at boot, and still catches up', async () => {
    // The docs promise a queue that is down at startup never blocks the
    // server (#570 review): the reconcile failure warns, the boot
    // continues, and the catch-up — a one-shot job under the fixed id,
    // independent of the scheduler — is still queued.
    const store = fakeStore({
      stored: schedule({ frequency: 'daily', time: '03:00' }),
      lastRun: local(2026, 11, 25, 4, 0).toISOString(),
    });
    const { run, enqueue, warn } = boot(store, {
      sync: vi.fn(async (): Promise<void> => {
        throw new Error('redis down');
      }),
    });
    await expect(run()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      { code: 'backup_schedule_unsynced' },
      'Could not re-apply the backup schedule',
    );
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('survives a queue that is down at boot', async () => {
    const store = fakeStore({
      stored: schedule({ frequency: 'daily', time: '03:00' }),
      lastRun: local(2026, 11, 25, 4, 0).toISOString(),
    });
    const enqueue = vi.fn(async (): Promise<string> => {
      throw new Error('redis down');
    });
    const { run, warn } = boot(store, { enqueue });
    // A queue that is down must not stop the server; the next slot — or the
    // next boot — tries again.
    await expect(run()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      { code: 'backup_catchup_unqueued' },
      'Could not queue the catch-up backup',
    );
  });
});