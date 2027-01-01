import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  EMAIL_QUEUE_NAME,
  JOB_NAMES,
  type connectionOptionsFromUrl,
} from '@mediarr/queue';
import type { Logger } from '../lib/logger.js';
import { createBookSender, type BookSenderDeps } from './send.js';

/** With the wait between them, over after a few minutes. */
const TRIES = 3;
const FIRST_WAIT_MS = 30_000;

/** The queue and the worker that send books (issue #442). */
export function startBookSending({
  redis,
  connection,
  logger,
  ...deps
}: Omit<BookSenderDeps, 'logger'> & {
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  logger: Logger;
}) {
  const queue = createQueue(connection, EMAIL_QUEUE_NAME);
  const run = createBookSender({ ...deps, logger });
  const worker = createWorker(
    connection,
    {
      [JOB_NAMES.bookSend]: (job) =>
        run((job.data as { sendId: string }).sendId, job.attemptsMade + 1 >= TRIES),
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
          attempts: TRIES,
          backoff: { type: 'exponential', delay: FIRST_WAIT_MS },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    },
    async close(): Promise<void> {
      await worker.close();
      await queue.close();
    },
  };
}
