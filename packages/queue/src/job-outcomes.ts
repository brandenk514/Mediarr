/**
 * Per-job-name outcome recording (issue #514).
 *
 * BullMQ's `getJobCounts` counts by state for the whole queue, and
 * Mediarr's jobs carry `removeOnComplete`/`removeOnFail` (#289), so the
 * completed and failed counts stay at or near zero however many jobs run —
 * a failing import sweep would show as zero failures. This module listens
 * to the worker's `completed` and `failed` events — the same events
 * `attachJobFailureLogging` listens to — and records what actually
 * happened per job name in Redis:
 *
 * - `job-outcomes:<job name>` — one hash per job name: the cumulative
 *   `completed`/`failed` counters plus the last run's time, outcome,
 *   duration and static error code. One small key per job name — bounded
 *   by `JOB_NAMES` itself — so it carries no TTL.
 * - `job-outcomes:<job name>:<YYYY-MM-DD>` — the day's counters in a UTC
 *   daily bucket, so the counters survive a server restart and #268's
 *   daily rollup can read a finished day. The TTL is armed once and never
 *   extended: the day is a fixed window (the login-throttle counters'
 *   rule).
 *
 * A failure counts when the job finally fails: BullMQ emits `failed` for
 * every failed attempt, and only the final one — the one BullMQ stamps
 * `finishedOn` on — is an outcome. Retried attempts are not.
 *
 * Failures store only the static error code `describeJobFailure` extracts
 * (issue #288's rule) — never a raw error message. Recording is best
 * effort: a Redis fault is warned about and swallowed, so it can never
 * fail or delay the job whose outcome it describes.
 */

import { describeJobFailure } from './job-failure.js';

export type JobOutcome = 'completed' | 'failed';

/** How long a daily outcome bucket lives; #268's rollup reads finished days. */
export const JOB_OUTCOME_RETENTION_SECONDS = 30 * 24 * 60 * 60;

const KEY_PREFIX = 'job-outcomes:';

/** The job's cumulative record — one small hash per job name. */
export function jobOutcomeLatestKey(jobName: string): string {
  return `${KEY_PREFIX}${jobName}`;
}

/** The job's counters for one UTC day (`YYYY-MM-DD`). */
export function jobOutcomeDailyKey(jobName: string, day: string): string {
  return `${KEY_PREFIX}${jobName}:${day}`;
}

/** The subset of a BullMQ `Job` read when recording an outcome. */
export interface JobOutcomeJob {
  name?: string;
  processedOn?: number | null;
  finishedOn?: number | null;
}

/** The subset of a BullMQ `Worker` needed here; real workers satisfy it. */
export interface JobOutcomeEventSink {
  on(
    event: 'completed',
    listener: (job: JobOutcomeJob | undefined) => void,
  ): unknown;
  on(
    event: 'failed',
    listener: (job: JobOutcomeJob | undefined, error: unknown) => void,
  ): unknown;
}

/** The subset of an ioredis client the recorder writes through. */
export interface JobOutcomeRedisClient {
  eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

/** The subset of an ioredis client the reader reads through. */
export interface JobOutcomeReadClient {
  hgetall(key: string): Promise<Record<string, string>>;
}

/** The subset of a pino logger needed here; pino instances satisfy it. */
export interface JobOutcomeLogger {
  warn(fields: Record<string, unknown>, message: string): void;
}

/**
 * Records one outcome as a single script: the day bucket's counter is
 * incremented and its TTL armed if it has none (a fixed window — an
 * existing TTL is never extended), the job's cumulative counter is
 * incremented, and the latest record is overwritten. One round trip, so a
 * crash cannot leave a counter key behind without its TTL.
 *
 * KEYS[1] is the day bucket, KEYS[2] the latest record. ARGV[1] is the
 * retention in seconds, ARGV[2] the outcome — which doubles as the counter
 * field and the latest record's `lastOutcome` — and ARGV[3..5] the last
 * run's ISO time, duration in ms and static error code, each '' when it
 * does not apply.
 */
const RECORD_OUTCOME_SCRIPT = `
redis.call('HINCRBY', KEYS[1], ARGV[2], 1)
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
redis.call('HINCRBY', KEYS[2], ARGV[2], 1)
redis.call('HSET', KEYS[2], 'lastRunAt', ARGV[3], 'lastOutcome', ARGV[2], 'lastDurationMs', ARGV[4], 'lastErrorCode', ARGV[5])
return 1
`;

/** The UTC day a timestamp falls on — the daily bucket's date part. */
function utcDay(timestampMs: number): string {
  return new Date(timestampMs).toISOString().slice(0, 10);
}

export interface JobOutcomeRecordingDeps {
  /** The Redis client the counters are written through. */
  redis: JobOutcomeRedisClient;
  /** Warns when a recording fails; a recording never fails the job. */
  logger?: JobOutcomeLogger;
  /** Daily bucket lifetime; defaults to the 30-day retention. */
  retentionSeconds?: number;
  /** The clock seam: the outcome time when the job carries none. */
  now?: () => number;
}

/** Attaches `completed`/`failed` outcome recording to a worker (issue #514). */
export function attachJobOutcomeRecording(
  worker: JobOutcomeEventSink,
  deps: JobOutcomeRecordingDeps,
): void {
  worker.on('completed', (job) => {
    if (job === undefined) {
      return;
    }
    void recordOutcome(deps, job, 'completed', undefined);
  });
  worker.on('failed', (job, error) => {
    if (job === undefined) {
      return;
    }
    // BullMQ emits `failed` for every failed attempt; only the final one —
    // the one BullMQ stamps `finishedOn` on when no retry remains — is an
    // outcome. A retried attempt is not yet a failure.
    if (job.finishedOn == null) {
      return;
    }
    void recordOutcome(deps, job, 'failed', error);
  });
}

async function recordOutcome(
  deps: JobOutcomeRecordingDeps,
  job: JobOutcomeJob,
  outcome: JobOutcome,
  error: unknown,
): Promise<void> {
  const jobName = job.name;
  if (jobName === undefined || jobName === '') {
    return;
  }
  try {
    const finishedAt = job.finishedOn ?? deps.now?.() ?? Date.now();
    const durationMs =
      job.processedOn != null && job.finishedOn != null
        ? Math.max(0, job.finishedOn - job.processedOn)
        : null;
    // #288's extraction, reduced to the static code: never the message.
    const errorCode =
      outcome === 'failed' ? describeJobFailure(undefined, error).errorCode : undefined;
    await deps.redis.eval(
      RECORD_OUTCOME_SCRIPT,
      2,
      jobOutcomeDailyKey(jobName, utcDay(finishedAt)),
      jobOutcomeLatestKey(jobName),
      deps.retentionSeconds ?? JOB_OUTCOME_RETENTION_SECONDS,
      outcome,
      new Date(finishedAt).toISOString(),
      durationMs === null ? '' : String(durationMs),
      errorCode === undefined ? '' : String(errorCode),
    );
  } catch {
    // Best effort (#514): the job's own outcome already happened — a Redis
    // fault here must not fail or delay it, only cost the stats a record.
    deps.logger?.warn(
      { jobName, reason: 'outcome_recording_failed' },
      'Job outcome recording failed',
    );
  }
}

/** One job's recorded outcomes, as the system stats' queue section shows them. */
export interface JobOutcomeRecord {
  /** Cumulative completed jobs recorded for the job name. */
  completed: number;
  /** Cumulative finally-failed jobs recorded for the job name. */
  failed: number;
  /** ISO-8601 time of the most recent recorded outcome. */
  lastRunAt: string | null;
  lastOutcome: JobOutcome | null;
  lastDurationMs: number | null;
  /**
   * The static error code of the last failure (#288's extraction), never a
   * raw message; null for a completion or a failure without a static code.
   */
  lastErrorCode: string | null;
}

function toCount(value: string | undefined): number {
  const parsed = Number(value ?? '0');
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function toNullableNumber(value: string | undefined): number | null {
  if (value === undefined || value === '') {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toNullableText(value: string | undefined): string | null {
  return value === undefined || value === '' ? null : value;
}

/**
 * Reads every job's recorded outcomes (#514). A job that has never run —
 * or one whose record is absent — answers zeros and nulls, so callers get
 * an entry for every requested name. The daily buckets are #268's to read;
 * this answers the live reading from the cumulative records.
 */
export async function readJobOutcomes(
  client: JobOutcomeReadClient,
  jobNames: readonly string[],
): Promise<Record<string, JobOutcomeRecord>> {
  const entries = await Promise.all(
    jobNames.map(async (jobName): Promise<[string, JobOutcomeRecord]> => {
      const latest = await client.hgetall(jobOutcomeLatestKey(jobName));
      return [
        jobName,
        {
          completed: toCount(latest['completed']),
          failed: toCount(latest['failed']),
          lastRunAt: toNullableText(latest['lastRunAt']),
          lastOutcome:
            latest['lastOutcome'] === 'completed' || latest['lastOutcome'] === 'failed'
              ? latest['lastOutcome']
              : null,
          lastDurationMs: toNullableNumber(latest['lastDurationMs']),
          lastErrorCode: toNullableText(latest['lastErrorCode']),
        },
      ];
    }),
  );
  return Object.fromEntries(entries);
}