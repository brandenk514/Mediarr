import type { Redis } from 'ioredis';
import {
  attachJobFailureLogging,
  attachJobOutcomeRecording,
  createQueue,
  createWorker,
  JOB_NAMES,
  WANTED_GET_QUEUE_NAME,
  type connectionOptionsFromUrl,
  type JobName,
} from '@mediarr/queue';
import type { WantedGetReason, WantedModule } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import { createWantedGets, type ModuleGet, type WantedGetJob, type WantedGets } from './get.js';

const SWEEP_JOBS: Record<WantedModule, JobName> = {
  tv: JOB_NAMES.tvWantedSearch,
  movies: JOB_NAMES.movieWantedSearch,
  music: JOB_NAMES.musicWantedSearch,
  books: JOB_NAMES.booksWantedSearch,
};

/** The queue and worker for the searches that somebody asked for (issue #595). */
export function startWantedGets({
  modules,
  sweepQueue,
  whyNoSearch,
  redis,
  connection,
  logger,
}: {
  modules: Record<WantedModule, ModuleGet>;
  /** The queue that the sweeps run on. */
  sweepQueue: ReturnType<typeof createQueue>;
  /** Why a module's sweep would do nothing now (#646); null when it would search. */
  whyNoSearch(module: WantedModule): Promise<WantedGetReason | null>;
  redis: Redis;
  connection: ReturnType<typeof connectionOptionsFromUrl>;
  logger: Logger;
}): { gets: WantedGets; queue: ReturnType<typeof createQueue>; close(): Promise<void> } {
  const queue = createQueue(connection, WANTED_GET_QUEUE_NAME);
  const ephemeral = { removeOnComplete: true, removeOnFail: true };
  const gets = createWantedGets(modules, {
    whyNoSearch,
    async enqueue(job) {
      // Not deduplicated here: the tracker keeps two presses apart, and a press
      // right after a search ends must not be dropped as part of it.
      await queue.add(JOB_NAMES.wantedGet, job, ephemeral);
    },
    async startSweep(module) {
      // eslint-disable-next-line security/detect-object-injection -- a typed module id, never input
      const name = SWEEP_JOBS[module];
      await sweepQueue.add(name, {}, {
        ...ephemeral,
        deduplication: { id: `${name}.asked`, keepLastIfActive: true },
      });
    },
  });
  const worker = createWorker(
    connection,
    { [JOB_NAMES.wantedGet]: (job) => gets.run(job.data as WantedGetJob) },
    // Few at a time, so that a click on every row doesn't flood the indexers.
    2,
    WANTED_GET_QUEUE_NAME,
  );
  attachJobFailureLogging(worker, logger);
  attachJobOutcomeRecording(worker, { redis, logger });
  return {
    gets,
    queue,
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
