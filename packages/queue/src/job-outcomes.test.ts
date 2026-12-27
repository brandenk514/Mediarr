import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  JOB_OUTCOME_RETENTION_SECONDS,
  attachJobOutcomeRecording,
  jobOutcomeDailyKey,
  jobOutcomeLatestKey,
  readJobOutcomes,
  type JobOutcomeEventSink,
  type JobOutcomeJob,
} from './job-outcomes.js';

/**
 * The outcome recorder (#514) at its seams: the worker events against a
 * fake sink that captures the listeners so tests drive and await them, and
 * the Redis writes against a fake client capturing the script calls — the
 * same minimal-interface pattern `job-failure.test.ts` uses. The Lua script
 * itself is verified live on the test stack, like the login-throttle's.
 */

/** Mirrors the repo's domain-error shape: static code, message = code. */
class CodedError extends Error {
  constructor(
    readonly code: string,
    name = 'DownloadClientError',
  ) {
    super(code);
    this.name = name;
  }
}

/** A fixed outcome time: 2026-12-27T23:30:00.000Z, the UTC day 2026-12-27. */
const OUTCOME_AT = Date.parse('2026-12-27T23:30:00.000Z');
const OUTCOME_ISO = '2026-12-27T23:30:00.000Z';

interface EvalCall {
  keys: string[];
  args: Array<string | number>;
}

function fakeRedis(options: { evalError?: Error } = {}): {
  calls: EvalCall[];
  eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
} {
  const calls: EvalCall[] = [];
  return {
    calls,
    async eval(_script: string, numberOfKeys: number, ...args: Array<string | number>) {
      calls.push({
        keys: args.slice(0, numberOfKeys) as string[],
        args: args.slice(numberOfKeys) as Array<string | number>,
      });
      if (options.evalError !== undefined) {
        throw options.evalError;
      }
      return 1;
    },
  };
}

/** Captures the listeners `attachJobOutcomeRecording` registers. */
function fakeSink(): {
  sink: JobOutcomeEventSink;
  /** Calls one event's listeners and awaits their recordings. */
  settle(event: 'completed' | 'failed', ...args: unknown[]): Promise<void>;
} {
  const listeners = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const sink: JobOutcomeEventSink = {
    on(event, listener) {
      const existing = listeners.get(event) ?? [];
      existing.push(listener as (...args: unknown[]) => unknown);
      listeners.set(event, existing);
      return sink;
    },
  };
  return {
    sink,
    async settle(event, ...args) {
      await Promise.all(
        (listeners.get(event) ?? []).map((listener) => listener(...args)),
      );
    },
  };
}

function processedJob(overrides: Partial<JobOutcomeJob> = {}): JobOutcomeJob {
  return {
    name: 'download.import',
    processedOn: OUTCOME_AT - 1500,
    finishedOn: OUTCOME_AT,
    ...overrides,
  };
}

describe('attachJobOutcomeRecording (#514)', () => {
  it('records a completion with its duration, the day bucket and the latest key', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis });
    await settle('completed', processedJob());
    expect(redis.calls).toHaveLength(1);
    expect(redis.calls[0]).toEqual({
      keys: [
        jobOutcomeDailyKey('download.import', '2026-12-27'),
        jobOutcomeLatestKey('download.import'),
      ],
      args: [JOB_OUTCOME_RETENTION_SECONDS, 'completed', OUTCOME_ISO, '1500', ''],
    });
  });

  it('records a final failure with the static error code, never the message', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis });
    // A static code on an error whose message carries a value: only the
    // code may ride into Redis (#288's rule).
    const coded = Object.assign(new Error('connect ECONNREFUSED postgres://user:s3cret@db:5432/mediarr'), {
      code: 'no_root_folder',
    });
    await settle('failed', processedJob(), coded);
    expect(redis.calls).toHaveLength(1);
    expect(redis.calls[0]?.args).toEqual([
      JOB_OUTCOME_RETENTION_SECONDS,
      'failed',
      OUTCOME_ISO,
      '1500',
      'no_root_folder',
    ]);
    expect(JSON.stringify(redis.calls[0])).not.toContain('s3cret');
  });

  it('drops a failure code that could carry values', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis });
    const urlError = Object.assign(new Error('request failed'), {
      code: 'postgres://user:s3cret@db:5432/mediarr',
    });
    await settle('failed', processedJob(), urlError);
    expect(redis.calls[0]?.args).toEqual([
      JOB_OUTCOME_RETENTION_SECONDS,
      'failed',
      OUTCOME_ISO,
      '1500',
      '',
    ]);
  });

  it('counts a retried attempt as no failure — only the final one is an outcome', async () => {
    // The acceptance shape: attempt 1 fails and will be retried (no
    // finishedOn), attempt 2 completes — one completion, no failure.
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis });
    await settle('failed', processedJob({ finishedOn: null }), new Error('boom'));
    expect(redis.calls).toHaveLength(0);
    await settle('completed', processedJob());
    expect(redis.calls).toHaveLength(1);
    expect(redis.calls[0]?.args[1]).toBe('completed');
  });

  it('counts a job that fails all its attempts exactly once', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis });
    await settle('failed', processedJob({ finishedOn: null }), new Error('boom'));
    await settle('failed', processedJob({ finishedOn: null }), new Error('boom'));
    await settle('failed', processedJob(), new CodedError('import_failed'));
    expect(redis.calls).toHaveLength(1);
    expect(redis.calls[0]?.args[1]).toBe('failed');
  });

  it('falls back to the clock when the outcome carries no finishedOn', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis, now: () => OUTCOME_AT });
    await settle('completed', { name: 'tv.import', processedOn: OUTCOME_AT - 100 });
    expect(redis.calls[0]).toEqual({
      keys: [
        jobOutcomeDailyKey('tv.import', '2026-12-27'),
        jobOutcomeLatestKey('tv.import'),
      ],
      // No finishedOn: no duration, and the clock's time is the outcome's.
      args: [JOB_OUTCOME_RETENTION_SECONDS, 'completed', OUTCOME_ISO, '', ''],
    });
  });

  it('buckets by the UTC day of the outcome time', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis });
    await settle(
      'completed',
      processedJob({
        processedOn: Date.parse('2026-12-27T23:59:58.000Z'),
        finishedOn: Date.parse('2026-12-27T23:59:59.000Z'),
      }),
    );
    await settle(
      'completed',
      processedJob({
        processedOn: Date.parse('2026-12-28T00:00:00.000Z'),
        finishedOn: Date.parse('2026-12-28T00:00:01.000Z'),
      }),
    );
    expect(redis.calls.map((call) => call.keys[0])).toEqual([
      'job-outcomes:download.import:2026-12-27',
      'job-outcomes:download.import:2026-12-28',
    ]);
  });

  it('honours a custom retention', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis, retentionSeconds: 60 });
    await settle('completed', processedJob());
    expect(redis.calls[0]?.args[0]).toBe(60);
  });

  it('records nothing for a job without a name', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis();
    attachJobOutcomeRecording(sink, { redis });
    await settle('completed', { finishedOn: OUTCOME_AT, processedOn: OUTCOME_AT - 1 });
    await settle('failed', { finishedOn: OUTCOME_AT }, new Error('boom'));
    expect(redis.calls).toHaveLength(0);
  });

  it('warns about a Redis fault and lets the job through', async () => {
    const { sink, settle } = fakeSink();
    const redis = fakeRedis({ evalError: new Error('redis down') });
    const logger = { warn: vi.fn() };
    attachJobOutcomeRecording(sink, { redis, logger });
    // The recording rejects internally — the settle resolves, and the
    // job's own outcome is unchanged.
    await expect(settle('completed', processedJob())).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { jobName: 'download.import', reason: 'outcome_recording_failed' },
      'Job outcome recording failed',
    );
  });

  it('never lets a recording fault reach the event emitter', () => {
    // The real workers emit synchronously: an uncaught rejection here would
    // crash the process, so the emit itself must stay throw-free even with
    // a Redis that is down.
    const emitter = new EventEmitter();
    attachJobOutcomeRecording(emitter, {
      redis: fakeRedis({ evalError: new Error('redis down') }),
      logger: { warn: vi.fn() },
    });
    expect(() => emitter.emit('completed', processedJob())).not.toThrow();
    expect(() => emitter.emit('failed', processedJob(), new Error('boom'))).not.toThrow();
  });
});

describe('readJobOutcomes (#514)', () => {
  function fakeReadClient(hashes: Record<string, Record<string, string>> = {}): {
    requested: string[];
    hgetall(key: string): Promise<Record<string, string>>;
  } {
    const table = new Map(Object.entries(hashes));
    const requested: string[] = [];
    return {
      requested,
      async hgetall(key: string) {
        requested.push(key);
        return table.get(key) ?? {};
      },
    };
  }

  const ZERO = {
    completed: 0,
    failed: 0,
    lastRunAt: null,
    lastOutcome: null,
    lastDurationMs: null,
    lastErrorCode: null,
  };

  it('answers zeros and nulls for a job that has not run', async () => {
    const client = fakeReadClient();
    const outcomes = await readJobOutcomes(client, ['download.import', 'tv.import']);
    expect(outcomes).toEqual({ 'download.import': ZERO, 'tv.import': ZERO });
    // The cumulative records are the only keys read — the daily buckets
    // are #268's.
    expect(client.requested).toEqual([
      'job-outcomes:download.import',
      'job-outcomes:tv.import',
    ]);
  });

  it('parses the recorded counters and the last outcome', async () => {
    const client = fakeReadClient({
      'job-outcomes:download.import': {
        completed: '7',
        failed: '2',
        lastRunAt: OUTCOME_ISO,
        lastOutcome: 'failed',
        lastDurationMs: '1500',
        lastErrorCode: '23505',
      },
    });
    const outcomes = await readJobOutcomes(client, ['download.import']);
    expect(outcomes['download.import']).toEqual({
      completed: 7,
      failed: 2,
      lastRunAt: OUTCOME_ISO,
      lastOutcome: 'failed',
      lastDurationMs: 1500,
      lastErrorCode: '23505',
    });
  });

  it('maps empty fields to nulls and malformed values to zeros', async () => {
    const client = fakeReadClient({
      'job-outcomes:tv.import': {
        completed: 'not-a-number',
        lastRunAt: '',
        lastOutcome: 'exploded',
        lastDurationMs: '',
        lastErrorCode: '',
      },
    });
    const outcomes = await readJobOutcomes(client, ['tv.import']);
    expect(outcomes['tv.import']).toEqual(ZERO);
  });
});