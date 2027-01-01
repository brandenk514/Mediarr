import { describe, expect, it, vi } from 'vitest';
import { createSourceJobs } from './jobs.js';
import type { StoredLibrarySource } from './settings.js';
import { createWorkGate } from './work-gate.js';

const never = new Promise<never>(() => {});

describe('createWorkGate', () => {
  it('runs jobs side by side', async () => {
    const gate = createWorkGate();
    void gate.run(() => never);
    expect(await gate.run(async () => 1)).toBe(1);
  });

  it('waits for a job that is running, and keeps the next one waiting', async () => {
    const gate = createWorkGate();
    const order: string[] = [];
    let end!: () => void;
    const job = gate.run(() => new Promise<void>((resolve) => (end = resolve)));
    const alone = gate.alone(async () => {
      await Promise.resolve();
      order.push('switch');
    });
    const next = gate.run(async () => void order.push('next'));
    order.push('job ends');
    end();
    await Promise.all([job, alone, next]);
    expect(order).toEqual(['job ends', 'switch', 'next']);
  });

  it('gives up on a job that takes long, and lets the others go on', async () => {
    const gate = createWorkGate(5);
    void gate.run(() => never);
    const work = vi.fn();
    expect(await gate.alone(work)).toBeNull();
    expect(work).not.toHaveBeenCalled();
    expect(await gate.run(async () => 'on')).toBe('on');
  });

  it('opens again after a switch that failed, and allows one at a time', async () => {
    const gate = createWorkGate();
    const failed = gate.alone(() => Promise.reject(new Error('no')));
    expect(await gate.alone(async () => 1)).toBeNull();
    await expect(failed).rejects.toThrow('no');
    expect(await gate.alone(async () => 2)).toEqual({ result: 2 });
  });
});

describe('createSourceJobs', () => {
  const setup = (stored: Partial<StoredLibrarySource>, modules: string[] = []) =>
    createSourceJobs({
      store: {
        get: async () => ({
          source: 'folders',
          switchedAt: null,
          searchesPaused: false,
          ...stored,
        }),
      },
      gate: createWorkGate(),
      rootFolders: { list: async () => modules.map((moduleId) => ({ moduleId })) as never },
      logger: { info: vi.fn() },
    });
  const runs = async (make: (run: () => Promise<void>) => (job: unknown) => Promise<void>) => {
    const run = vi.fn(async () => {});
    await make(run)({});
    return run.mock.calls.length === 1;
  };

  it('leaves a media server alone that is not used', async () => {
    const sync = (stored: Partial<StoredLibrarySource>) =>
      runs((run) => setup(stored).withMediaServer('sync', run));
    expect(await sync({ source: 'folders' })).toBe(false);
    expect(await sync({ source: 'media_server' })).toBe(true);
  });

  it('searches for nothing while the switch waits for an admin', async () => {
    const search = (stored: Partial<StoredLibrarySource>, modules: string[]) =>
      runs((run) => setup(stored, modules).search('movies', run));
    const switchedAt = '2027-01-01T00:00:00.000Z';
    expect(await search({ searchesPaused: true, switchedAt }, ['movies'])).toBe(false);
    expect(await search({ switchedAt }, ['movies'])).toBe(true);
    expect(await search({ switchedAt }, ['tv'])).toBe(false);
    expect(await search({}, [])).toBe(true);
  });

  it('says why a search would do nothing', async () => {
    const why = (stored: Partial<StoredLibrarySource>, modules: string[]) =>
      setup(stored, modules).whyNoSearch('movies');
    const switchedAt = '2027-01-01T00:00:00.000Z';
    expect(await why({ searchesPaused: true, switchedAt }, ['movies'])).toBe('searches_paused');
    expect(await why({ switchedAt }, ['tv'])).toBe('no_media_folder');
    expect(await why({ switchedAt }, ['movies'])).toBeNull();
  });
});
