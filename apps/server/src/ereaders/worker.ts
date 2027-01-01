import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  EMAIL_QUEUE_NAME,
  JOB_NAMES,
  putBack,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { createBookSender, SendStopped, type BookSenderDeps } from './send.js';

const TRIES = 3;
const FIRST_WAIT_MS = 30_000;

/** The queue and the worker that send books (issue #442). */
export function startBookSending({
  redis,
  connection,
  logger,
  ...deps
}: Omit<BookSenderDeps, 'logger' | 'signal'> & {
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  logger: Logger;
}) {
  const queue = createQueue(connection, EMAIL_QUEUE_NAME);
  const shutdown = new AbortController();
  const run = createBookSender({ ...deps, logger, signal: shutdown.signal });
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.bookSend]: async (job) => {
        try {
          await run((job.data as { sendId: string }).sendId, job.attemptsMade + 1 >= TRIES);
        } catch (error) {
          if (error instanceof SendStopped) await putBack(job);
          throw error;
        }
      },
    },
    2,
    EMAIL_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  attachJobOutcomeRecording(worker, { redis, logger });
  return {
    queue,
    /** The job holds only the id: no address may end up in Redis. */
    async enqueue(sendId: string): Promise<void> {
      await queue.add(
        JOB_NAMES.bookSend,
        { sendId },
        {
          // To find it again.
          jobId: sendId,
          attempts: TRIES,
          backoff: { type: 'exponential', delay: FIRST_WAIT_MS },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    },
    /** Every job is removed once it is over. */
    async isQueued(sendId: string): Promise<boolean> {
      return (await queue.getJob(sendId)) != null;
    },
    async close(): Promise<void> {
      // Abort first: a large file can take minutes, and Docker waits ten seconds.
      shutdown.abort();
      await worker.close();
      await queue.close();
    },
  };
}
