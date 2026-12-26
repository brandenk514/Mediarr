import { describe, expect, it, vi } from 'vitest';
import type { BackupDto, BackupLastResultDto } from '@mediarr/shared';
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
};

function fakes() {
  return {
    create: vi.fn(async (): Promise<BackupDto> => DTO),
    set: vi.fn(async (_result: BackupLastResultDto) => undefined),
    warn: vi.fn(),
  };
}

function job(f = fakes()) {
  const deps: BackupJobDeps = {
    service: { create: f.create },
    status: { get: vi.fn(async () => null), set: f.set },
    logger: { warn: f.warn },
    now: () => NOW,
  };
  return { job: createBackupJob(deps), f };
}

describe('createBackupJob (#568)', () => {
  it('records a successful backup as the last result', async () => {
    const { job: run, f } = job();
    await expect(run()).resolves.toBeUndefined();
    expect(f.set).toHaveBeenCalledWith({ at: NOW.toISOString(), ok: true, code: null });
    expect(f.warn).not.toHaveBeenCalled();
  });

  it('records a static failure and lets the job finish', async () => {
    const f = fakes();
    f.create.mockRejectedValueOnce(new BackupError(502, 'disk_full'));
    const { job: run } = job(f);
    // A static code is not a job failure: the outcome lives in settings, and
    // the queue must not retry a dump the admin has to fix first.
    await expect(run()).resolves.toBeUndefined();
    expect(f.set).toHaveBeenCalledWith({ at: NOW.toISOString(), ok: false, code: 'disk_full' });
    expect(f.warn).toHaveBeenCalledWith({ code: 'disk_full' }, 'Backup job failed');
  });

  it('records an unexpected failure under a generic code and fails the job', async () => {
    const f = fakes();
    f.create.mockRejectedValueOnce(new Error('boom: /secret/path must never reach settings'));
    const { job: run } = job(f);
    await expect(run()).rejects.toThrow('boom');
    // The error message stays out of settings: only the static code is
    // stored, so no path or driver detail can leak into the API (#568).
    expect(f.set).toHaveBeenCalledWith({ at: NOW.toISOString(), ok: false, code: 'backup_failed' });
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
    await expect(run()).resolves.toBeUndefined();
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