import { describe, expect, it, vi } from 'vitest';
import { createProviderLookups } from './provider-lookups.js';

describe('createProviderLookups', () => {
  it('keeps an answer for a while, but no failure', async () => {
    let time = 0;
    const lookups = createProviderLookups({ now: () => time, ttlMs: 100 });
    const load = vi.fn(async () => 'answer').mockRejectedValueOnce(new Error('down'));
    await expect(lookups.get('a', load)).rejects.toThrow('down');
    await expect(lookups.get('a', load)).resolves.toBe('answer');
    time = 99;
    await lookups.get('a', load);
    expect(load).toHaveBeenCalledTimes(2);
    time = 100;
    await lookups.get('a', load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('keeps no more than so many, the newest ones', async () => {
    const lookups = createProviderLookups({ now: () => 0, ttlMs: 100, maxEntries: 2 });
    const load = vi.fn(async () => null);
    for (const url of ['a', 'b', 'c']) await lookups.get(url, load);
    await lookups.get('b', load);
    await lookups.get('c', load);
    expect(load).toHaveBeenCalledTimes(3);
    await lookups.get('a', load);
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('drops what is too old before anything that is not', async () => {
    let time = 0;
    const lookups = createProviderLookups({ now: () => time, ttlMs: 100, maxEntries: 2 });
    const load = vi.fn(async () => null);
    await lookups.get('old', load);
    time = 60;
    await lookups.get('fresh', load);
    time = 120;
    await lookups.get('new', load);
    await lookups.get('fresh', load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('abandons a lookup once everybody who asked has gone', async () => {
    const lookups = createProviderLookups({ now: () => 0, ttlMs: 100 });
    const abandoned: AbortSignal[] = [];
    const load = (signal: AbortSignal) => {
      abandoned.push(signal);
      return new Promise<string>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
        if (abandoned.length === 2) resolve('second');
      });
    };
    const [one, two] = [new AbortController(), new AbortController()];
    const answers = Promise.allSettled([
      lookups.get('a', load, one.signal),
      lookups.get('a', load, two.signal),
    ]);
    one.abort();
    expect(abandoned.map(({ aborted }) => aborted)).toEqual([false]);
    two.abort();
    expect(abandoned.map(({ aborted }) => aborted)).toEqual([true]);
    // Somebody new gets a lookup of their own.
    await expect(lookups.get('a', load)).resolves.toBe('second');
    expect((await answers).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    await expect(lookups.get('b', load, one.signal)).rejects.toThrow();
    expect(abandoned).toHaveLength(2);
  });

  it('goes on for a caller who never goes', async () => {
    const lookups = createProviderLookups({ now: () => 0, ttlMs: 100 });
    const gone = new AbortController();
    let abandoned: AbortSignal | undefined;
    let finish = (_: string) => {};
    const load = (signal: AbortSignal) => {
      abandoned = signal;
      return new Promise<string>((resolve) => (finish = resolve));
    };
    const stays = lookups.get('a', load);
    const goes = lookups.get('a', load, gone.signal);
    gone.abort();
    expect(abandoned?.aborted).toBe(false);
    finish('answer');
    expect(await Promise.all([stays, goes])).toEqual(['answer', 'answer']);
  });
});
