/** What only a mocked `spawn` can show; ffprobe.test.ts runs real programs. */
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { runTool } from './run-tool.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

it('fails, and does not end the server, when there is no free file descriptor', async () => {
  // What Node does then: no pipes, no pid, and the error a moment later.
  const child = new EventEmitter();
  vi.mocked(spawn).mockReturnValueOnce(child as ChildProcess);
  const error = Object.assign(new Error('spawn ffprobe EMFILE'), { code: 'EMFILE' });
  process.nextTick(() => child.emit('error', error));
  await expect(
    runTool({
      command: 'ffprobe',
      args: [],
      inputFd: 0,
      timeoutMs: 1000,
      maxOutputBytes: 1000,
      background: true,
    }),
  ).rejects.toBe(error);
});
