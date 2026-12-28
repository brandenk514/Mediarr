import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFsGate } from './fs-gate.js';

describe('createFsGate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const unresponsive = { code: 'unresponsive' };
  const busy = { code: 'busy' };

  /** A task that stays pending, as on a dead network drive, until finish(). */
  function hanging() {
    let finish = () => {};
    const task = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = () => resolve('done');
        }),
    );
    return { task, finish: () => finish() };
  }

  const gateOfTwo = () => createFsGate({ timeoutMs: 1000, maxRunning: 2 });

  it('passes results and errors through, and leaves no timer behind', async () => {
    const gate = gateOfTwo();
    await expect(gate.run('/a', async () => 1)).resolves.toBe(1);
    await expect(
      gate.run('/a', async () => {
        throw new Error('EIO');
      }),
    ).rejects.toThrow('EIO');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up on a folder that does not answer, and refuses it until the call returns', async () => {
    const gate = gateOfTwo();
    const dead = hanging();
    const first = expect(gate.run('/dead', dead.task)).rejects.toMatchObject(unresponsive);
    await vi.advanceTimersByTimeAsync(1000);
    await first;

    const next = vi.fn(async () => 'fresh');
    await expect(gate.run('/dead', next)).rejects.toMatchObject(unresponsive);
    expect(next).not.toHaveBeenCalled();
    await expect(gate.run('/healthy', async () => 'fine')).resolves.toBe('fine');

    dead.finish();
    await vi.advanceTimersByTimeAsync(0);
    await expect(gate.run('/dead', next)).resolves.toBe('fresh');
  });

  it('gives one folder a single thread, however many calls arrive at once', async () => {
    const gate = gateOfTwo();
    const dead = hanging();
    const calls = Promise.all(
      Array.from({ length: 50 }, () =>
        expect(gate.run('/dead', dead.task)).rejects.toMatchObject(unresponsive),
      ),
    );
    await expect(gate.run('/healthy', async () => 'fine')).resolves.toBe('fine');
    await vi.advanceTimersByTimeAsync(1000);
    await calls;
    expect(dead.task).toHaveBeenCalledTimes(1);
  });

  it('starts no more than its share when every folder is dead, and says what it does not know', async () => {
    const gate = gateOfTwo();
    const drives = [hanging(), hanging(), hanging()];
    const calls = Promise.all([
      expect(gate.run('/a', drives[0]!.task)).rejects.toMatchObject(unresponsive),
      expect(gate.run('/b', drives[1]!.task)).rejects.toMatchObject(unresponsive),
      expect(gate.run('/c', drives[2]!.task)).rejects.toMatchObject(busy),
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    await calls;
    expect(drives[2]!.task).not.toHaveBeenCalled();
    await expect(gate.run('/c', drives[2]!.task)).rejects.toMatchObject(busy);

    drives[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    await expect(gate.run('/c', async () => 'fine')).resolves.toBe('fine');
  });

  it('keeps threads for the check before an import, up to a limit', async () => {
    const gate = createFsGate({ timeoutMs: 1000, maxRunning: 2, keptForImports: 1 });
    const forImport = { forImport: true };
    const drives = [hanging(), hanging(), hanging()];
    const calls = Promise.all(
      ['/a', '/b'].map((folder, index) =>
        expect(gate.run(folder, drives[index]!.task)).rejects.toMatchObject(unresponsive),
      ),
    );
    // Both before and after the dead folders are known to be dead.
    await expect(gate.run('/healthy', async () => 'fine', forImport)).resolves.toBe('fine');
    await vi.advanceTimersByTimeAsync(1000);
    await calls;
    await expect(gate.run('/healthy', async () => 'fine')).rejects.toMatchObject(busy);
    await expect(gate.run('/healthy', async () => 'fine', forImport)).resolves.toBe('fine');
    // A folder known to be dead does not get a second thread this way.
    await expect(gate.run('/a', drives[0]!.task, forImport)).rejects.toMatchObject(unresponsive);
    expect(drives[0]!.task).toHaveBeenCalledTimes(1);

    const third = expect(gate.run('/c', drives[2]!.task, forImport)).rejects.toMatchObject(
      unresponsive,
    );
    await vi.advanceTimersByTimeAsync(1000);
    await third;
    await expect(gate.run('/healthy', async () => 'fine', forImport)).rejects.toMatchObject(busy);
  });

  it('runs what must happen in the end one by one, once the folder answers again', async () => {
    const gate = gateOfTwo();
    const dead = hanging();
    const read = expect(gate.run('/dead', dead.task)).rejects.toMatchObject(unresponsive);
    await vi.advanceTimersByTimeAsync(1000);
    await read;

    const closes = [hanging(), hanging()];
    const closing = closes.map(({ task }) => gate.run('/dead', task, { mustRun: true }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(closes[0]!.task).not.toHaveBeenCalled();
    await expect(gate.run('/healthy', async () => 'fine')).resolves.toBe('fine');

    dead.finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(closes[0]!.task).toHaveBeenCalledOnce();
    expect(closes[1]!.task).not.toHaveBeenCalled();
    // One that hangs itself counts as overdue for everyone else.
    await expect(gate.run('/dead', async () => 1)).rejects.toMatchObject(unresponsive);

    closes[0]!.finish();
    await vi.advanceTimersByTimeAsync(0);
    closes[1]!.finish();
    await expect(Promise.all(closing)).resolves.toEqual(['done', 'done']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs what waited once a thread is free', async () => {
    const gate = gateOfTwo();
    const slow = [hanging(), hanging()];
    const running = [gate.run('/a', slow[0]!.task), gate.run('/b', slow[1]!.task)];
    const waiting = gate.run('/c', async () => 'waited');
    slow[0]!.finish();
    await expect(waiting).resolves.toBe('waited');
    slow[1]!.finish();
    await Promise.all(running);
  });
});
