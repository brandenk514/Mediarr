import { describe, expect, it, vi } from 'vitest';
import { createPausableSearches } from './searches.js';
import type { StoredLibraryMatch } from './settings.js';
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
      order.push('match');
    });
    const next = gate.run(async () => void order.push('next'));
    order.push('job ends');
    end();
    await Promise.all([job, alone, next]);
    expect(order).toEqual(['job ends', 'match', 'next']);
  });

  it('gives up on a job that takes long, and lets the others go on', async () => {
    const gate = createWorkGate(5);
    void gate.run(() => never);
    const work = vi.fn();
    expect(await gate.alone(work)).toBeNull();
    expect(work).not.toHaveBeenCalled();
    expect(await gate.run(async () => 'on')).toBe('on');
  });

  it('opens again after matching that failed, and allows one at a time', async () => {
    const gate = createWorkGate();
    const failed = gate.alone(() => Promise.reject(new Error('no')));
    expect(await gate.alone(async () => 1)).toBeNull();
    await expect(failed).rejects.toThrow('no');
    expect(await gate.alone(async () => 2)).toEqual({ result: 2 });
  });
});

describe('createPausableSearches', () => {
  const matchedAt = '2027-01-01T00:00:00.000Z';
  const setup = (stored: StoredLibraryMatch, modules: string[]) =>
    createPausableSearches({
      store: { get: async () => stored },
      gate: createWorkGate(),
      rootFolders: { list: async () => modules.map((moduleId) => ({ moduleId })) as never },
      logger: { info: vi.fn() },
    });

  it.each([
    ['match', null, ['movies'], 'searches_paused'],
    ['review', matchedAt, ['movies'], 'searches_paused'],
    ['done', matchedAt, ['tv'], 'no_media_folder'],
    ['done', matchedAt, ['movies'], null],
    // Nothing was ever matched here, so nothing is paused either.
    ['done', null, [], null],
  ] as const)('with the step %s, matched %s and folders for %j: %s', async (step, at, modules, reason) => {
    const searches = setup({ step, matchedAt: at }, [...modules]);
    const run = vi.fn(async () => {});
    await searches.search('movies', run)();
    expect(run).toHaveBeenCalledTimes(reason === null ? 1 : 0);
    expect(await searches.whyNoSearch('movies')).toBe(reason);
  });
});
