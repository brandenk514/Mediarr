/** The jobs that send books (issue #442). What they do is tested in ereaders.test.ts. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { JOB_NAMES } from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { createBookSender, SendStopped, type BookSenderDeps } from './send.js';
import { startBookSending } from './worker.js';

interface FakeJob {
  data: { sendId: string };
  attemptsMade: number;
  token: string;
  moveToWait(token: string): Promise<number>;
}

const mocks = vi.hoisted(() => ({
  run: vi.fn<(sendId: string, isLastTry: boolean) => Promise<void>>(),
  queue: { add: vi.fn(), getJob: vi.fn(), close: vi.fn() },
  closeWorker: vi.fn(),
  handlers: {} as Record<string, (job: unknown) => Promise<void>>,
}));

vi.mock('./send.js', async (original) => ({
  ...(await original<object>()),
  createBookSender: vi.fn(() => mocks.run),
}));
vi.mock('@mediarr/queue', async (original) => ({
  ...(await original<object>()),
  createQueue: () => mocks.queue,
  createWorker: (_connection: unknown, handlers: typeof mocks.handlers) => {
    mocks.handlers = handlers;
    return { close: mocks.closeWorker };
  },
  attachJobFailureLogging: vi.fn(),
  attachJobOutcomeRecording: vi.fn(),
}));

const start = () =>
  startBookSending({
    ...({} as Omit<BookSenderDeps, 'logger' | 'signal'>),
    ...{ redis: {} as Redis, connection: {} as never, logger: {} as Logger },
  });
const job = (attemptsMade: number): FakeJob => ({
  ...{ data: { sendId: 's1' }, attemptsMade, token: 't1' },
  moveToWait: vi.fn(async () => 0),
});

describe('the jobs that send books', () => {
  beforeEach(() => void vi.clearAllMocks());

  it('are found by the id of the send', async () => {
    const sending = start();
    await sending.enqueue('s1');
    expect(mocks.queue.add).toHaveBeenCalledWith(
      JOB_NAMES.bookSend,
      { sendId: 's1' },
      expect.objectContaining({ jobId: 's1', removeOnComplete: true, removeOnFail: true }),
    );
    mocks.queue.getJob.mockResolvedValueOnce({ id: 's1' }).mockResolvedValueOnce(undefined);
    expect(await sending.isQueued('s1')).toBe(true);
    expect(await sending.isQueued('s1')).toBe(false);
  });

  it('know their last try', async () => {
    start();
    for (const attemptsMade of [0, 1, 2]) await mocks.handlers[JOB_NAMES.bookSend]!(job(attemptsMade));
    expect(mocks.run.mock.calls).toEqual([['s1', false], ['s1', false], ['s1', true]]);
  });

  it('end at a shutdown, and wait for the next start', async () => {
    const sending = start();
    const { signal } = vi.mocked(createBookSender).mock.calls[0]![0];
    mocks.closeWorker.mockImplementationOnce(async () => expect(signal!.aborted).toBe(true));
    expect(signal!.aborted).toBe(false);
    await sending.close();
    expect(mocks.closeWorker).toHaveBeenCalledOnce();

    mocks.run.mockRejectedValueOnce(new SendStopped());
    const stopped = job(2);
    await expect(mocks.handlers[JOB_NAMES.bookSend]!(stopped)).rejects.toMatchObject({
      name: 'WaitingError',
    });
    expect(stopped.moveToWait).toHaveBeenCalledWith('t1');

    mocks.run.mockRejectedValueOnce(new Error('something else'));
    const failed = job(0);
    await expect(mocks.handlers[JOB_NAMES.bookSend]!(failed)).rejects.toThrow('something else');
    expect(failed.moveToWait).not.toHaveBeenCalled();
  });
});
