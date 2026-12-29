import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BACKUP_SCHEDULE,
  type BackupDto,
  type BackupLastResultDto,
  type BackupOrigin,
  type BackupSchedule,
} from '@mediarr/shared';
import { BackupError } from './service.js';
import { createBackupJob, type BackupJobDeps } from './job.js';

const NOW = new Date('2026-12-26T16:30:00.000Z');
const DTO: BackupDto = {
  name: 'backup-20261226T163000Z.dump',
  createdAt: NOW.toISOString(),
  sizeBytes: 1,
  mediarrVersion: '0.10.0',
  schemaVersion: 35,
  postgresVersion: '18.7',
  origin: 'manual',
};

/** A backup the scheduler made: retention counts and removes these (#570). */
function scheduledBackup(name: string): BackupDto {
  return { ...DTO, name, origin: 'scheduled' };
}

/** A dump listed by its file alone (#569 restore) — no manifest, no origin. */
function fileOnlyBackup(name: string): BackupDto {
  return {
    name,
    createdAt: '2026-12-24T00:00:00.000Z',
    sizeBytes: 1,
    mediarrVersion: null,
    schemaVersion: null,
    postgresVersion: null,
  };
}

function fakes() {
  return {
    create: vi.fn(async (_origin?: BackupOrigin): Promise<BackupDto> => DTO),
    list: vi.fn(async (): Promise<BackupDto[]> => []),
    remove: vi.fn(async (_name: string): Promise<boolean> => true),
    set: vi.fn(async (_result: BackupLastResultDto) => undefined),
    getStoredSchedule: vi.fn(
      async (): Promise<BackupSchedule | null> => ({ ...DEFAULT_BACKUP_SCHEDULE }),
    ),
    setLastScheduledRun: vi.fn(async (_at: string) => undefined),
    warn: vi.fn(),
    info: vi.fn(),
  };
}

type Fakes = ReturnType<typeof fakes>;

function job(f: Fakes = fakes()) {
  const deps: BackupJobDeps = {
    service: { create: f.create, list: f.list, remove: f.remove },
    status: { get: vi.fn(async () => null), set: f.set },
    scheduleStore: {
      getStoredSchedule: f.getStoredSchedule,
      setLastScheduledRun: f.setLastScheduledRun,
    },
    logger: { warn: f.warn, info: f.info },
    now: () => NOW,
  };
  return { job: createBackupJob(deps), f };
}

/** The scheduled job's envelope, as the BullMQ scheduler delivers it. */
const SCHEDULED_JOB = { data: { origin: 'scheduled' } };

describe('createBackupJob (#568)', () => {
  it('records a successful backup as the last result', async () => {
    const { job: run, f } = job();
    await expect(run()).resolves.toBeUndefined();
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: true,
      code: null,
      origin: 'manual',
    });
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('records a static failure and still fails the job', async () => {
    const f = fakes();
    f.create.mockRejectedValueOnce(new BackupError(502, 'disk_full'));
    const { job: run } = job(f);
    // A failed backup must fail the job too (#514): the queue's own
    // completed/failed counts stay at zero under removeOnFail, so the
    // worker's failed event is the only place a failure can be counted —
    // swallowing the BackupError here would show it as completed. The
    // static code is recorded either way, so the settings page and the
    // queue's lastErrorCode carry the same reason.
    await expect(run()).rejects.toThrow(BackupError);
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: false,
      code: 'disk_full',
      origin: 'manual',
    });
    expect(f.warn).toHaveBeenCalledWith({ code: 'disk_full' }, 'Backup job failed');
  });

  it('rejects on disk_full after recording the result and the scheduled run', async () => {
    const f = fakes();
    f.create.mockRejectedValueOnce(new BackupError(502, 'disk_full'));
    const { job: run } = job(f);

    // #514 review: the scheduled dump fails — the job must reject so the
    // outcome recording counts a failure — and both records are written
    // before the rethrow: the settings result and the spent-slot marker.
    await expect(run(SCHEDULED_JOB)).rejects.toThrow(BackupError);
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: false,
      code: 'disk_full',
      origin: 'scheduled',
    });
    expect(f.setLastScheduledRun).toHaveBeenCalledWith(NOW.toISOString());
    // A failed backup still trims nothing (#570).
    expect(f.list).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });

  it('records an unexpected failure under a generic code and fails the job', async () => {
    const f = fakes();
    f.create.mockRejectedValueOnce(new Error('boom: /secret/path must never reach settings'));
    const { job: run } = job(f);
    await expect(run()).rejects.toThrow('boom');
    // The error message stays out of settings: only the static code is
    // stored, so no path or driver detail can leak into the API (#568).
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: false,
      code: 'backup_failed',
      origin: 'manual',
    });
    expect(f.warn).toHaveBeenCalledWith({ code: 'backup_failed' }, 'Backup job failed');
  });

  it('survives a settings write that fails on success', async () => {
    const f = fakes();
    f.set.mockRejectedValueOnce(new Error('settings down'));
    const { job: run } = job(f);
    // A finished backup must not turn into a failed job because the record
    // could not be stored; the log says the record is missing, nothing more.
    await expect(run()).resolves.toBeUndefined();
    expect(f.warn).toHaveBeenCalledWith(
      { code: 'backup_result_unrecorded' },
      'Could not store the backup result',
    );
  });

  it('survives a settings write that fails on failure', async () => {
    const f = fakes();
    f.create.mockRejectedValueOnce(new BackupError(503, 'backup_storage_unavailable'));
    f.set.mockRejectedValueOnce(new Error('settings down'));
    const { job: run } = job(f);
    // The backup was already failing; an unrecordable result only costs the
    // settings page its record — the job still rejects, so #514 counts the
    // failure either way.
    await expect(run()).rejects.toThrow(BackupError);
    expect(f.warn).toHaveBeenNthCalledWith(
      1,
      { code: 'backup_storage_unavailable' },
      'Backup job failed',
    );
    expect(f.warn).toHaveBeenNthCalledWith(
      2,
      { code: 'backup_result_unrecorded' },
      'Could not store the backup result',
    );
  });
});

describe('createBackupJob schedule behaviors (#570)', () => {
  it('stamps a scheduled run and marks the slot spent', async () => {
    const { job: run, f } = job();
    await expect(run(SCHEDULED_JOB)).resolves.toBeUndefined();
    expect(f.create).toHaveBeenCalledWith('scheduled');
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: true,
      code: null,
      origin: 'scheduled',
    });
    // The marker is what the boot catch-up reads: a slot that ran must not
    // run again after a restart.
    expect(f.setLastScheduledRun).toHaveBeenCalledWith(NOW.toISOString());
    expect(f.info).not.toHaveBeenCalled();
  });

  it('removes only the oldest scheduled backups beyond keep, never the others', async () => {
    const backups: BackupDto[] = [
      scheduledBackup('backup-20261226T160000Z.dump'),
      scheduledBackup('backup-20261225T160000Z.dump'),
      scheduledBackup('backup-20261224T160000Z.dump'),
      scheduledBackup('backup-20261223T160000Z.dump'),
      { ...DTO, name: 'backup-20261222T160000Z.dump' },
      fileOnlyBackup('backup-20261221T160000Z.dump'),
    ];
    const f = fakes();
    f.getStoredSchedule.mockResolvedValue({ ...DEFAULT_BACKUP_SCHEDULE, keep: 2 });
    f.list.mockImplementation(async () => [...backups]);
    f.remove.mockImplementation(async (name: string) => {
      const index = backups.findIndex((backup) => backup.name === name);
      if (index < 0) {
        throw new BackupError(404, 'no_such_backup');
      }
      backups.splice(index, 1);
      return true;
    });
    const { job: run } = job(f);

    await expect(run(SCHEDULED_JOB)).resolves.toBeUndefined();
    // list() is newest first: with keep 2 the two oldest SCHEDULED dumps go,
    // and nothing else — not the manual backup, not the dump listed by its
    // file alone (#570 acceptance), whatever it is named.
    expect(f.remove.mock.calls.map(([name]) => name)).toEqual([
      'backup-20261224T160000Z.dump',
      'backup-20261223T160000Z.dump',
    ]);
    expect(backups.map((backup) => backup.name)).toEqual([
      'backup-20261226T160000Z.dump',
      'backup-20261225T160000Z.dump',
      'backup-20261222T160000Z.dump',
      'backup-20261221T160000Z.dump',
    ]);
    // The settings page reads the list again once the result is there (#571).
    expect(f.set.mock.invocationCallOrder[0]).toBeGreaterThan(
      f.remove.mock.invocationCallOrder.at(-1) ?? Infinity,
    );
  });

  it('takes a lowered keep count at the next good backup, not before', async () => {
    const backups: BackupDto[] = [
      scheduledBackup('backup-20261226T160000Z.dump'),
      scheduledBackup('backup-20261225T160000Z.dump'),
      scheduledBackup('backup-20261224T160000Z.dump'),
      scheduledBackup('backup-20261223T160000Z.dump'),
    ];
    const f = fakes();
    f.list.mockImplementation(async () => [...backups]);
    f.remove.mockImplementation(async (name: string) => {
      backups.splice(
        backups.findIndex((backup) => backup.name === name),
        1,
      );
      return true;
    });
    // The settings edit itself removes nothing (the routes test pins that);
    // retention reads the CURRENT schedule on every successful scheduled
    // run, so the first run honors keep 3 and the next one honors a lowered
    // keep 2.
    f.getStoredSchedule
      .mockResolvedValueOnce({ ...DEFAULT_BACKUP_SCHEDULE, keep: 3 })
      .mockResolvedValue({ ...DEFAULT_BACKUP_SCHEDULE, keep: 2 });
    const { job: run } = job(f);

    await run(SCHEDULED_JOB);
    expect(f.remove).toHaveBeenCalledTimes(1);
    expect(backups).toHaveLength(3);
    await run(SCHEDULED_JOB);
    expect(f.remove).toHaveBeenCalledTimes(2);
    expect(backups).toHaveLength(2);
    expect(backups.map((backup) => backup.name)).toEqual([
      'backup-20261226T160000Z.dump',
      'backup-20261225T160000Z.dump',
    ]);
  });

  it('removes nothing after failures, however many fail in a row', async () => {
    const f = fakes();
    f.create.mockRejectedValue(new BackupError(502, 'disk_full'));
    const { job: run } = job(f);

    // Every attempt fails the job (#514) — and each one still spends its
    // slot and records its result below.
    await expect(run(SCHEDULED_JOB)).rejects.toThrow(BackupError);
    await expect(run(SCHEDULED_JOB)).rejects.toThrow(BackupError);
    await expect(run(SCHEDULED_JOB)).rejects.toThrow(BackupError);
    // A failed backup never touches the retention pass (#570 acceptance):
    // the oldest backups survive every failure until one succeeds.
    expect(f.list).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
    // Each attempt still spends its slot: the boot catch-up must not rerun
    // a failed schedule as if it never happened.
    expect(f.setLastScheduledRun).toHaveBeenCalledTimes(3);
    expect(f.set).toHaveBeenCalledTimes(3);
  });

  it('skips a scheduled slot that lands while a dump runs, recording no failure', async () => {
    const f = fakes();
    f.create.mockRejectedValue(new BackupError(409, 'backup_in_progress'));
    const { job: run } = job(f);

    // #570 acceptance: a scheduled backup that starts while one made by
    // hand is running does not fail — the running dump IS a fresh backup,
    // and a recorded failure would make #571 cry wolf over a schedule that
    // did run.
    await expect(run(SCHEDULED_JOB)).resolves.toBeUndefined();
    expect(f.set).not.toHaveBeenCalled();
    expect(f.warn).not.toHaveBeenCalled();
    expect(f.info).toHaveBeenCalledWith(
      { code: 'backup_skipped_in_progress' },
      'Scheduled backup skipped: a dump is already running',
    );
    // The slot is spent: no catch-up reruns it after a restart.
    expect(f.setLastScheduledRun).toHaveBeenCalledWith(NOW.toISOString());
  });

  it('records a manual trigger that lands while a dump runs', async () => {
    const f = fakes();
    f.create.mockRejectedValue(new BackupError(409, 'backup_in_progress'));
    const { job: run } = job(f);

    // The mirror of the skip: the admin asked for one and deserves to see
    // that it did not run (#568's recorded-outcome posture).
    await expect(run()).resolves.toBeUndefined();
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: false,
      code: 'backup_in_progress',
      origin: 'manual',
    });
    expect(f.warn).toHaveBeenCalledWith({ code: 'backup_in_progress' }, 'Backup job failed');
    expect(f.setLastScheduledRun).not.toHaveBeenCalled();
  });

  it('marks a failed scheduled attempt spent and fails the job on an unexpected error', async () => {
    const f = fakes();
    f.create.mockRejectedValue(new Error('boom'));
    const { job: run } = job(f);

    await expect(run(SCHEDULED_JOB)).rejects.toThrow('boom');
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: false,
      code: 'backup_failed',
      origin: 'scheduled',
    });
    expect(f.setLastScheduledRun).toHaveBeenCalledWith(NOW.toISOString());
  });

  it('does not un-succeed the backup when the retention pass fails', async () => {
    const f = fakes();
    f.list.mockRejectedValue(new Error('directory unreadable'));
    const { job: run } = job(f);

    // The dump finished and is recorded; a retention that cannot run only
    // warns — the next good scheduled backup tries again (#570). Retention
    // is the schedule's own chore (#570 review), so the pass that fails is
    // a SCHEDULED job's.
    await expect(run(SCHEDULED_JOB)).resolves.toBeUndefined();
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: true,
      code: null,
      origin: 'scheduled',
    });
    expect(f.warn).toHaveBeenCalledWith(
      { code: 'backup_retention_skipped' },
      'Could not enforce the backup retention',
    );
  });

  it('never touches retention from a manual backup, however far past keep', async () => {
    const f = fakes();
    f.getStoredSchedule.mockResolvedValue({ ...DEFAULT_BACKUP_SCHEDULE, keep: 1 });
    f.list.mockResolvedValue([
      scheduledBackup('backup-20261226T160000Z.dump'),
      scheduledBackup('backup-20261225T160000Z.dump'),
      scheduledBackup('backup-20261224T160000Z.dump'),
    ]);
    const { job: run } = job(f);

    // #570 review: "back up now" is not the schedule's business — a manual
    // backup must never remove scheduled backups, not even with the
    // schedule turned off and the scheduled list far past keep. The pass is
    // never started, so neither the list nor a removal is touched.
    await expect(run()).resolves.toBeUndefined();
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: true,
      code: null,
      origin: 'manual',
    });
    expect(f.list).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });

  it('skips retention when the stored schedule is unreadable', async () => {
    const f = fakes();
    f.getStoredSchedule.mockResolvedValue(null);
    f.list.mockResolvedValue([
      scheduledBackup('backup-20261226T160000Z.dump'),
      scheduledBackup('backup-20261225T160000Z.dump'),
    ]);
    const { job: run } = job(f);

    // #570 review: a corrupted settings row reads as the default keep — an
    // admin keeping 30 must not lose 23 backups to it. Retention skips the
    // pass and says so; the next good backup with a readable row trims.
    await expect(run(SCHEDULED_JOB)).resolves.toBeUndefined();
    expect(f.remove).not.toHaveBeenCalled();
    expect(f.warn).toHaveBeenCalledWith(
      { code: 'backup_retention_unreadable' },
      'Backup retention skipped: the stored schedule is unreadable',
    );
  });

  it('warns and moves on when one removal fails', async () => {
    const f = fakes();
    f.getStoredSchedule.mockResolvedValue({ ...DEFAULT_BACKUP_SCHEDULE, keep: 1 });
    f.list.mockResolvedValue([
      scheduledBackup('backup-20261226T160000Z.dump'),
      scheduledBackup('backup-20261225T160000Z.dump'),
      scheduledBackup('backup-20261224T160000Z.dump'),
    ]);
    f.remove.mockRejectedValueOnce(new BackupError(404, 'no_such_backup'));
    const { job: run } = job(f);

    await expect(run(SCHEDULED_JOB)).resolves.toBeUndefined();
    expect(f.warn).toHaveBeenCalledWith(
      { code: 'backup_retention_failed' },
      'Could not remove an expired scheduled backup',
    );
    // The second expired backup is still removed after the first failed.
    expect(f.remove).toHaveBeenCalledTimes(2);
  });

  it('does not fail a finished backup when the marker write fails', async () => {
    const f = fakes();
    f.setLastScheduledRun.mockRejectedValue(new Error('settings down'));
    const { job: run } = job(f);

    await expect(run(SCHEDULED_JOB)).resolves.toBeUndefined();
    expect(f.set).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      ok: true,
      code: null,
      origin: 'scheduled',
    });
    expect(f.warn).toHaveBeenCalledWith(
      { code: 'backup_run_unrecorded' },
      'Could not record the scheduled backup run',
    );
  });
});