import { readFile } from 'node:fs/promises';
import { sql } from 'drizzle-orm';
import type { MediarrDb } from '@mediarr/db';
import type { Redis } from 'ioredis';
import {
  JOB_NAMES,
  readJobOutcomes,
  type createQueue,
  type JobOutcomeReadClient,
} from '@mediarr/queue';
import type {
  SystemPostgresStatsDto,
  SystemQueueStatsDto,
  SystemRedisStatsDto,
  SystemServerCgroupDto,
  SystemServerProcessDto,
  SystemStatsResponseDto,
  SystemTableSizeDto,
} from '@mediarr/shared';
import type { ApiTrafficMetrics } from '../lib/api-traffic.js';
import type { StorageCollector } from './storage.js';

/**
 * The in-app system collectors (M19, issue #266): one reading per source,
 * assembled into the admin-only system stats on request. Zero new
 * privileges — Postgres catalog queries, one Redis `INFO`, BullMQ job
 * counts with the per-job-name outcomes the worker records (#514), the
 * process's own memory and the server container's own cgroup files. The
 * API-traffic aggregates are not collected here: they live in the
 * request-logging middleware's memory (#266) and ride in through
 * `apiTraffic`, and so does the storage collector (#513), which measures
 * through the process's shared filesystem gate (#604) and degrades per
 * folder — reason codes for the folders it cannot measure. The Docker tier
 * is slice B's (#267), env-gated, and adds its section to the response
 * additively — nothing here anticipates it.
 *
 * The Postgres queries follow the stats store's seam: raw SQL fragments
 * over literal identifiers, checked with a recording driver without a
 * live Postgres. `pg_database_size` and `pg_total_relation_size` answer
 * int8, which postgres-js hands over as their text form — there is no
 * parser registered for int8 — so every figure rides through `toNumber`.
 * The cgroup reader is injected the same way: the default reads
 * /sys/fs/cgroup and answers null for anything unreadable, which is the
 * non-container dev answer, not an error.
 */

/** How many tables `topTables` answers with. */
const TOP_TABLE_LIMIT = 10;

/**
 * The kernel's "no limit" sentinel: cgroup v1 reports an unlimited memory
 * limit as a ULONG_MAX-ish value above this; v2 spells it "max" instead.
 */
const UNLIMITED_MEMORY = Number.MAX_SAFE_INTEGER;

/**
 * The cgroup file locations: v2's unified hierarchy first, v1's split
 * controllers as the fallback. A container sees its own cgroup at
 * /sys/fs/cgroup — self-only by design; a container can never see its
 * neighbours'.
 */
const CGROUP_V2 = {
  memoryCurrent: '/sys/fs/cgroup/memory.current',
  memoryMax: '/sys/fs/cgroup/memory.max',
  memoryStat: '/sys/fs/cgroup/memory.stat',
  cpuStat: '/sys/fs/cgroup/cpu.stat',
} as const;

const CGROUP_V1 = {
  memoryUsage: '/sys/fs/cgroup/memory/memory.usage_in_bytes',
  memoryLimit: '/sys/fs/cgroup/memory/memory.limit_in_bytes',
  memoryStat: '/sys/fs/cgroup/memory/memory.stat',
  cpuUsage: '/sys/fs/cgroup/cpuacct/cpuacct.usage',
  cpuStat: '/sys/fs/cgroup/cpu/cpu.stat',
} as const;

/** The no-cgroup answer: a dev run outside a container reads nothing. */
const NO_CGROUP: SystemServerCgroupDto = {
  memoryCurrentBytes: null,
  memoryLimitBytes: null,
  cpuUsageMs: null,
  cpuThrottledMs: null,
};

/** int8 arrives as text from postgres-js; every figure normalizes here. */
function toNumber(value: unknown): number {
  return Number(value);
}

/**
 * drizzle's execute answers the driver's result — an array of rows on
 * postgres-js, a `{ rows }` wrapper on the recording-driver seam — one
 * shape reader for both, the backups service's (#568).
 */
function rowsOf(result: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(result)) {
    return result as Array<Record<string, unknown>>;
  }
  const nested = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(nested) ? (nested as Array<Record<string, unknown>>) : [];
}

/** Parses an INFO reply into its fields: '#' lines are section headers. */
function parseInfo(reply: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of reply.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      continue;
    }
    const split = trimmed.indexOf(':');
    if (split === -1) {
      continue;
    }
    fields[trimmed.slice(0, split)] = trimmed.slice(split + 1);
  }
  return fields;
}

/** One "name value" line of a cgroup stat file; null when the key is absent. */
function statValue(stat: string, key: string): number | null {
  for (const line of stat.split('\n')) {
    const [name, value] = line.trim().split(/\s+/);
    if (name === key && value !== undefined) {
      return Number(value);
    }
  }
  return null;
}

/** The current database's size and activity, in two catalog queries (#266). */
async function postgresStats(db: MediarrDb): Promise<SystemPostgresStatsDto> {
  const base = rowsOf(
    await db.execute(sql`
      select pg_database_size(current_database()) as "databaseSizeBytes",
             d.numbackends as "connections",
             d.blks_hit as "blksHit",
             d.blks_read as "blksRead"
      from pg_stat_database d
      where d.datname = current_database()
    `),
  )[0];
  const blksHit = toNumber(base?.['blksHit']);
  const blksRead = toNumber(base?.['blksRead']);
  const accesses = blksHit + blksRead;
  const tables = rowsOf(
    await db.execute(sql`
      select n.nspname || '.' || c.relname as "table",
             pg_total_relation_size(c.oid) as "sizeBytes"
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r'
        and n.nspname not in ('pg_catalog', 'information_schema')
      order by pg_total_relation_size(c.oid) desc, n.nspname || '.' || c.relname
      limit ${TOP_TABLE_LIMIT}
    `),
  );
  return {
    databaseSizeBytes: toNumber(base?.['databaseSizeBytes']),
    topTables: tables.map(
      (row): SystemTableSizeDto => ({
        table: String(row['table']),
        sizeBytes: toNumber(row['sizeBytes']),
      }),
    ),
    connections: toNumber(base?.['connections']),
    // blks_hit / (blks_hit + blks_read), rounded to four decimals; null
    // while the database has had no block accesses at all.
    cacheHitRatio:
      accesses === 0 ? null : Math.round((blksHit / accesses) * 10_000) / 10_000,
  };
}

/** One INFO reading (#266): memory, clients, keyspace counters, ops rate. */
async function redisStats(redis: Redis): Promise<SystemRedisStatsDto> {
  const fields = parseInfo(await redis.info());
  return {
    usedMemoryBytes: toNumber(fields['used_memory']),
    connectedClients: toNumber(fields['connected_clients']),
    keyspaceHits: toNumber(fields['keyspace_hits']),
    keyspaceMisses: toNumber(fields['keyspace_misses']),
    opsPerSecond: toNumber(fields['instantaneous_ops_per_sec']),
  };
}

/**
 * The queue section (#266, #514), over every queue the process has — the
 * library scans run on one of their own (#637): whole-queue live counts from
 * `getJobCounts`, the live state grouped per job name from the queue's
 * current jobs, and the recorded outcomes the worker's events feed (#514 —
 * the queue's own completed/failed counts stay at zero under
 * `removeOnComplete`/`removeOnFail`, #289). `getJobs` drops each job's
 * state from the objects it answers, so the grouping reads the three live
 * states one call each — the same states the whole-queue counts answer. A
 * job enqueued under a name outside `JOB_NAMES` stays out of the
 * breakdown; the whole-queue counts include it.
 */
async function queueStats(
  queues: ReadonlyArray<ReturnType<typeof createQueue>>,
  outcomes: JobOutcomeReadClient,
): Promise<SystemQueueStatsDto> {
  const jobsIn = async (state: 'waiting' | 'active' | 'delayed') =>
    (await Promise.all(queues.map((queue) => queue.getJobs([state])))).flat();
  const [counts, waitingJobs, activeJobs, delayedJobs, recorded] = await Promise.all([
    Promise.all(queues.map((queue) => queue.getJobCounts())),
    jobsIn('waiting'),
    jobsIn('active'),
    jobsIn('delayed'),
    readJobOutcomes(outcomes, Object.values(JOB_NAMES)),
  ]);
  const total = (values: unknown[]) => values.reduce<number>((sum, value) => sum + toNumber(value), 0);
  return {
    waiting: total(counts.map((count) => count['waiting'])),
    active: total(counts.map((count) => count['active'])),
    delayed: total(counts.map((count) => count['delayed'])),
    jobs: Object.values(JOB_NAMES).map((jobName) => {
      // eslint-disable-next-line security/detect-object-injection -- fixed JOB_NAMES record keyed by one of its own names, never input
      const outcome = recorded[jobName];
      return {
        jobName,
        waiting: countInState(waitingJobs, jobName),
        active: countInState(activeJobs, jobName),
        delayed: countInState(delayedJobs, jobName),
        completed: outcome?.completed ?? 0,
        failed: outcome?.failed ?? 0,
        lastRunAt: outcome?.lastRunAt ?? null,
        lastOutcome: outcome?.lastOutcome ?? null,
        lastDurationMs: outcome?.lastDurationMs ?? null,
        lastErrorCode: outcome?.lastErrorCode ?? null,
      };
    }),
  };
}

/** How many of a state's jobs carry the given name (#514). */
function countInState(jobs: ReadonlyArray<{ name: string }>, jobName: string): number {
  let count = 0;
  for (const job of jobs) {
    if (job.name === jobName) {
      count += 1;
    }
  }
  return count;
}

/**
 * The server container's own cgroup stats (#266): v2 when its files are
 * all there, v1 when those are, nulls when neither — the non-container
 * answer. A memory limit is null while the container runs unlimited. The
 * memory figure subtracts the inactive file cache — the reclaimable page
 * cache `memory.stat` accounts for — the way `docker stats` does, so the
 * two agree on what the container is really using (#515): a raw
 * `memory.current` counts the cache too and can sit near the limit after
 * a large import while most of it is freeable.
 */
async function cgroupStats(
  read: (path: string) => Promise<string | null>,
): Promise<SystemServerCgroupDto> {
  const [memoryCurrent, memoryMax, cpuStat, memoryStat] = await Promise.all([
    read(CGROUP_V2.memoryCurrent),
    read(CGROUP_V2.memoryMax),
    read(CGROUP_V2.cpuStat),
    read(CGROUP_V2.memoryStat),
  ]);
  if (
    memoryCurrent !== null &&
    memoryMax !== null &&
    cpuStat !== null &&
    memoryStat !== null
  ) {
    const usageUsec = statValue(cpuStat, 'usage_usec');
    const throttledUsec = statValue(cpuStat, 'throttled_usec');
    return {
      memoryCurrentBytes:
        toNumber(memoryCurrent.trim()) - (statValue(memoryStat, 'inactive_file') ?? 0),
      memoryLimitBytes: memoryMax.trim() === 'max' ? null : toNumber(memoryMax.trim()),
      cpuUsageMs: usageUsec === null ? null : usageUsec / 1000,
      cpuThrottledMs: throttledUsec === null ? null : throttledUsec / 1000,
    };
  }
  const [memoryUsage, memoryLimit, cpuUsage, cpuStatV1, memoryStatV1] = await Promise.all([
    read(CGROUP_V1.memoryUsage),
    read(CGROUP_V1.memoryLimit),
    read(CGROUP_V1.cpuUsage),
    read(CGROUP_V1.cpuStat),
    read(CGROUP_V1.memoryStat),
  ]);
  if (
    memoryUsage !== null &&
    memoryLimit !== null &&
    cpuUsage !== null &&
    cpuStatV1 !== null &&
    memoryStatV1 !== null
  ) {
    const limit = toNumber(memoryLimit.trim());
    const throttledNs = statValue(cpuStatV1, 'throttled_time');
    return {
      // The v1 spelling of the same subtraction, and the hierarchical
      // one: total_inactive_file, not the cgroup's own inactive_file.
      memoryCurrentBytes:
        toNumber(memoryUsage.trim()) - (statValue(memoryStatV1, 'total_inactive_file') ?? 0),
      memoryLimitBytes: limit >= UNLIMITED_MEMORY ? null : limit,
      // cpuacct.usage and throttled_time answer nanoseconds.
      cpuUsageMs: toNumber(cpuUsage.trim()) / 1e6,
      cpuThrottledMs: throttledNs === null ? null : throttledNs / 1e6,
    };
  }
  return NO_CGROUP;
}

/** The default cgroup reader: the file's text, or null when unreadable. */
async function readFileOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8'); // eslint-disable-line security/detect-non-literal-fs-filename -- the path comes from the fixed cgroup location tables above
  } catch {
    return null;
  }
}

/** The process's own memory (#266), from process.memoryUsage(). */
function processStats(): SystemServerProcessDto {
  const usage = process.memoryUsage();
  return {
    rssBytes: usage.rss,
    heapUsedBytes: usage.heapUsed,
    heapTotalBytes: usage.heapTotal,
  };
}

export interface SystemStatsServiceDeps {
  db: MediarrDb;
  redis: Redis;
  /**
   * Every BullMQ queue of the process — the whole-queue counts (#266) and
   * the per-job-name live grouping (#514) add them up.
   */
  queues: ReadonlyArray<ReturnType<typeof createQueue>>;
  apiTraffic: ApiTrafficMetrics;
  /**
   * The storage collector (#513): root-folder disk space. Its probes run
   * through the process's shared filesystem gate (#604); per-folder faults
   * answer reason codes, while a fault in its root-folder listing fails the
   * reading like any other source.
   */
  storage: StorageCollector;
  /**
   * The cgroup file reader seam. The default reads /sys/fs/cgroup and
   * answers null for anything unreadable — a dev run outside a container
   * has no cgroup files, and the self section degrades to nulls there.
   */
  readCgroupFile?: (path: string) => Promise<string | null>;
}

export interface SystemStatsService {
  /** Every collector's current reading, assembled into the response (#266). */
  stats(): Promise<SystemStatsResponseDto>;
}

export function createSystemStatsService(deps: SystemStatsServiceDeps): SystemStatsService {
  const readCgroupFile = deps.readCgroupFile ?? readFileOrNull;
  return {
    async stats(): Promise<SystemStatsResponseDto> {
      // The collectors read independent sources at request time and the
      // answer is assembled from all of them, so one failing source fails
      // the whole reading. Two degradations are built in: the cgroup reader
      // answers nulls outside a container, because that absence is normal,
      // and the storage collector (#513) answers a reason code per folder,
      // because one dead mount must not fail the reading.
      const [postgres, redis, queue, cgroup, storage] = await Promise.all([
        postgresStats(deps.db),
        redisStats(deps.redis),
        queueStats(deps.queues, deps.redis),
        cgroupStats(readCgroupFile),
        deps.storage.stats(),
      ]);
      return {
        postgres,
        redis,
        queue,
        apiTraffic: deps.apiTraffic.snapshot(),
        server: { process: processStats(), cgroup },
        storage,
      };
    },
  };
}