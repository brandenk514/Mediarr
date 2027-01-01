import { describe, expect, it, vi } from 'vitest';
import { removeRetiredJobs } from './retired-jobs.js';

describe('removeRetiredJobs (#648)', () => {
  it('removes the schedules and waiting jobs of earlier versions, and no others', async () => {
    const job = (name: string) => ({ name, remove: vi.fn(async () => undefined) });
    const jobs = [job('library.scan'), job('tv.import'), job('library.files-scan')];
    const removeJobScheduler = vi.fn(async () => true);
    const queue = {
      getJobSchedulers: async () => [
        { key: 'media-server.health' },
        { key: 'module.sync' },
        { key: 'indexer.health' },
      ],
      removeJobScheduler,
      getJobs: async () => jobs,
    } as unknown as Parameters<typeof removeRetiredJobs>[0];

    expect(await removeRetiredJobs(queue)).toBe(4);
    expect(removeJobScheduler.mock.calls).toEqual([['media-server.health'], ['module.sync']]);
    expect(jobs.map(({ remove }) => remove.mock.calls.length)).toEqual([1, 1, 0]);
  });
});
