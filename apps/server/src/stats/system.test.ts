import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { JOB_NAMES, type createQueue } from '@mediarr/queue';
import {
  SYSTEM_STATS_RESPONSE_DTO,
  type SystemJobStatsDto,
  type SystemStorageDto,
} from '@mediarr/shared';
import { createApiTrafficMetrics } from '../lib/api-traffic.js';
import type { StorageCollector } from './storage.js';
import { createSystemStatsService, type SystemStatsService } from './system.js';

/**
 * The system collectors (#266, #514) at their seams: the Postgres SQL
 * against a recording driver — the same harness every store uses, no live
 * Postgres — the Redis and BullMQ readings against fakes answering one
 * call each, the cgroup reader against a canned file map, and the storage
 * collector (#513) against a canned section. The cgroup nulls, the storage
 * reason codes and the queue's recorded outcomes are the degradations built
 * in — one absent or dead source must not fail the reading. The queue
 * collector's #514 additions read the same way: the live state per job name
 * from the queue's jobs, the recorded outcomes from the recorder's Redis
 * hashes. The storage collector's own logic — grouping, reason codes, the
 * bounded checks — is storage.test.ts's; what is proven here is the wiring.
 */

/** A realistic INFO reply: section headers, CRLF line endings, noise lines. */
const INFO_REPLY = [
  '# Server',
  'redis_version:7.4.1',
  '# Clients',
  'connected_clients:4',
  '# Memory',
  'used_memory:1234567',
  'used_memory_human:1.18M',
  '# Stats',
  'total_connections_received:10',
  'instantaneous_ops_per_sec:12',
  '# Keyspace',
  'db0:keys=5,expires=0',
  'keyspace_hits:100',
  'keyspace_misses:7',
  '',
].join('\r\n');

const CPU_STAT_V2 =
  'usage_usec 1500000\nuser_usec 1000000\nsys_usec 500000\nnr_periods 100\nnr_throttled 2\nthrottled_usec 250000\n';

const CPU_STAT_V1 = 'nr_periods 100\nnr_throttled 2\nthrottled_time 250000000\n';

// The memory.stat fixtures keep their arithmetic honest: anon + file is
// the whole 209715200 of memory.current / usage_in_bytes, and file is
// inactive_file + active_file. The collector subtracts the inactive file
// cache the way `docker stats` does (#515): v2's inactive_file, or v1's
// hierarchical total_inactive_file. The v1 file carries a smaller local
// inactive_file on purpose — only the total is subtracted.
const MEMORY_STAT_V2 =
  'anon 125829120\nfile 83886080\nkernel_stack 0\nslab 0\nsock 0\nshmem 0\nfile_dirty 0\nfile_writeback 0\ninactive_anon 0\nactive_anon 125829120\ninactive_file 52428800\nactive_file 31457280\nunevictable 0\n';

const MEMORY_STAT_V1 =
  'cache 83886080\nrss 125829120\nrss_huge 0\nmapped_file 0\ndirty 0\nwriteback 0\nswap 0\ninactive_anon 0\nactive_anon 125829120\ninactive_file 1048576\nactive_file 31457280\nunevictable 0\ntotal_cache 83886080\ntotal_rss 125829120\ntotal_inactive_file 52428800\ntotal_active_file 31457280\n';

/** 209715200 (usage) − 52428800 (inactive file cache), the docker answer. */
const MEMORY_AFTER_SUBTRACTION = 157_286_400;

const V2_FILES = {
  '/sys/fs/cgroup/memory.current': '209715200',
  '/sys/fs/cgroup/memory.max': '536870912',
  '/sys/fs/cgroup/memory.stat': MEMORY_STAT_V2,
  '/sys/fs/cgroup/cpu.stat': CPU_STAT_V2,
};

const V1_FILES = {
  '/sys/fs/cgroup/memory/memory.usage_in_bytes': '209715200',
  '/sys/fs/cgroup/memory/memory.limit_in_bytes': '536870912',
  '/sys/fs/cgroup/memory/memory.stat': MEMORY_STAT_V1,
  '/sys/fs/cgroup/cpuacct/cpuacct.usage': '1500000000',
  '/sys/fs/cgroup/cpu/cpu.stat': CPU_STAT_V1,
};

// The row sets hold object rows: the collector's queries alias their
// columns, so the fixture rows carry the aliases as keys — unlike the
// stats store's positional-array rows.
function recordingDb(rowSets: Array<Record<string, unknown>[]> = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let next = 0;
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params: [...params] });
      return { rows: rowSets[next++] ?? [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

function fakeRedis(
  infoReply: string,
  hashes: Record<string, Record<string, string>> = {},
): Redis {
  const table = new Map(Object.entries(hashes));
  return {
    info: async () => infoReply,
    // The outcome recorder's cumulative hashes (#514); a missing key is an
    // absent record, answered as an empty hash like the real client.
    hgetall: async (key: string) => table.get(key) ?? {},
  } as unknown as Redis;
}

function fakeQueue(
  counts: Record<string, number>,
  jobsByState: Record<string, Array<{ name: string }>> = {},
): ReturnType<typeof createQueue> {
  return {
    getJobCounts: async () => counts,
    // getJobs answers one state per call, the way the collector reads it.
    getJobs: async (states: string[]) => jobsByState[states[0] ?? ''] ?? [],
  } as unknown as ReturnType<typeof createQueue>;
}

interface FakeCgroup {
  read: (path: string) => Promise<string | null>;
  /** Every path the reader was asked for, in order. */
  requested: string[];
}

function fakeCgroup(files: Record<string, string> = {}): FakeCgroup {
  const table = new Map(Object.entries(files));
  const requested: string[] = [];
  return {
    requested,
    read: async (path) => {
      requested.push(path);
      return table.get(path) ?? null;
    },
  };
}

/**
 * The section the fake storage collector answers (#513): a pass-through
 * fixture, not a storage reading — the collector's own logic is
 * storage.test.ts's.
 */
const STORAGE_SECTION: SystemStorageDto = {
  filesystems: [
    {
      totalBytes: 1_000_000,
      usedBytes: 400_000,
      availableBytes: 600_000,
      rootFolders: [{ path: '/media/tv', moduleId: 'tv' }],
    },
  ],
  unavailable: [{ path: '/media/books', moduleId: 'books', reason: 'not_found' }],
};

function fakeStorage(): StorageCollector {
  return { stats: async () => STORAGE_SECTION };
}

interface ServiceOptions {
  rowSets?: Array<Record<string, unknown>[]>;
  redisInfo?: string;
  /** The recorder's cumulative outcome hashes, keyed by Redis key (#514). */
  outcomeHashes?: Record<string, Record<string, string>>;
  queueCounts?: Record<string, number>;
  /** The queue's live jobs per state, keyed by the state name (#514). */
  queueJobs?: Record<string, Array<{ name: string }>>;
  /** The queues next to the shared one, such as the one for scans (#637). */
  otherQueues?: Array<ReturnType<typeof createQueue>>;
  cgroupFiles?: Record<string, string>;
  cgroup?: FakeCgroup;
  storage?: StorageCollector;
}

function service(options: ServiceOptions = {}): SystemStatsService {
  const { db } = recordingDb(options.rowSets);
  return createSystemStatsService({
    db,
    redis: fakeRedis(options.redisInfo ?? '', options.outcomeHashes ?? {}),
    queues: [fakeQueue(options.queueCounts ?? {}, options.queueJobs ?? {}), ...(options.otherQueues ?? [])],
    apiTraffic: createApiTrafficMetrics(),
    storage: options.storage ?? fakeStorage(),
    readCgroupFile: (options.cgroup ?? fakeCgroup(options.cgroupFiles)).read,
  });
}

/** The zero entry every JOB_NAMES member answers when it has not run (#514). */
function zeroJobs(): SystemJobStatsDto[] {
  return Object.values(JOB_NAMES).map((jobName) => ({
    jobName,
    waiting: 0,
    active: 0,
    delayed: 0,
    completed: 0,
    failed: 0,
    lastRunAt: null,
    lastOutcome: null,
    lastDurationMs: null,
    lastErrorCode: null,
  }));
}

/** One full base-row-set + table-row-set pair for the Postgres collector. */
const POSTGRES_ROWS = [
  [{ databaseSizeBytes: '8421344', connections: '3', blksHit: '100', blksRead: '2' }],
  [{ table: 'public.library_files', sizeBytes: '2097152' }],
];

describe('postgres collector (#266)', () => {
  it('reads size, connections and the cache-hit ratio — int8 text included', async () => {
    // pg_database_size and pg_total_relation_size answer int8, which
    // postgres-js hands over as text; every figure normalizes to a number.
    const { postgres } = await service({ rowSets: POSTGRES_ROWS }).stats();
    expect(postgres).toEqual({
      databaseSizeBytes: 8_421_344,
      topTables: [{ table: 'public.library_files', sizeBytes: 2_097_152 }],
      connections: 3,
      cacheHitRatio: 0.9804,
    });
  });

  it('answers a null cache-hit ratio before any block access', async () => {
    const { postgres } = await service({
      rowSets: [
        [{ databaseSizeBytes: '8421344', connections: '1', blksHit: '0', blksRead: '0' }],
        [],
      ],
    }).stats();
    expect(postgres.cacheHitRatio).toBeNull();
    expect(postgres.topTables).toEqual([]);
  });

  it('rounds the cache-hit ratio to four decimals', async () => {
    // 2 hits over 3 accesses: 0.66666… rounds to 0.6667.
    const { postgres } = await service({
      rowSets: [
        [{ databaseSizeBytes: '1', connections: '1', blksHit: '2', blksRead: '1' }],
        [],
      ],
    }).stats();
    expect(postgres.cacheHitRatio).toBe(0.6667);
  });

  it('queries the catalogs only — zero new privileges (#266)', async () => {
    const { db, queries } = recordingDb();
    await createSystemStatsService({
      db,
      redis: fakeRedis(INFO_REPLY),
      queues: [fakeQueue({})],
      apiTraffic: createApiTrafficMetrics(),
      storage: fakeStorage(),
      readCgroupFile: async () => null,
    }).stats();
    const base = queries[0]?.sql ?? '';
    const tables = queries[1]?.sql ?? '';
    expect(base).toContain('pg_database_size(current_database())');
    expect(base).toContain('pg_stat_database');
    expect(base).toContain('numbackends');
    expect(base).toContain('blks_hit');
    expect(base).toContain('blks_read');
    // The table query stays on ordinary tables, outside the system schemas,
    // biggest first, capped by the endpoint.
    expect(tables).toContain('pg_total_relation_size');
    expect(tables).toContain("relkind = 'r'");
    expect(tables).toContain("'pg_catalog'");
    expect(tables).toContain("'information_schema'");
    expect(tables).toContain('desc');
    expect(queries[1]?.params).toEqual([10]);
  });
});

describe('redis collector (#266)', () => {
  it('parses one INFO reading, section headers included', async () => {
    const { redis } = await service({ redisInfo: INFO_REPLY }).stats();
    expect(redis).toEqual({
      usedMemoryBytes: 1_234_567,
      connectedClients: 4,
      keyspaceHits: 100,
      keyspaceMisses: 7,
      opsPerSecond: 12,
    });
  });
});

describe('queue collector (#266, #514)', () => {
  it('answers the whole-queue live states from getJobCounts', async () => {
    const { queue } = await service({
      queueCounts: { waiting: 2, active: 1, delayed: 5, completed: 9, failed: 1 },
    }).stats();
    // The queue's own completed/failed counts are ignored — they stay at
    // zero under removeOnComplete/removeOnFail (#289); #514's per-job
    // records are the outcomes.
    expect(queue.waiting).toBe(2);
    expect(queue.active).toBe(1);
    expect(queue.delayed).toBe(5);
  });

  it('adds up every queue — library scans have one of their own (#637)', async () => {
    const { queue } = await service({
      queueCounts: { waiting: 2, active: 1, delayed: 5 },
      queueJobs: { active: [{ name: 'tv.regrade' }] },
      otherQueues: [
        fakeQueue(
          { waiting: 3, active: 1, delayed: 0 },
          {
            waiting: Array.from({ length: 3 }, () => ({ name: 'root-folder.scan' })),
            active: [{ name: 'root-folder.scan' }],
          },
        ),
      ],
    }).stats();
    expect(queue).toMatchObject({ waiting: 5, active: 2, delayed: 5 });
    const byName = new Map(queue.jobs.map((entry) => [entry.jobName, entry]));
    expect(byName.get('root-folder.scan')).toMatchObject({ waiting: 3, active: 1, delayed: 0 });
    expect(byName.get('tv.regrade')).toMatchObject({ waiting: 0, active: 1 });
  });

  it('groups the live state per job name — jobs outside JOB_NAMES stay out', async () => {
    const { queue } = await service({
      queueJobs: {
        waiting: [
          { name: 'download.import' },
          { name: 'download.import' },
          { name: 'some.other' },
        ],
        active: [{ name: 'tv.regrade' }],
        delayed: [{ name: 'download.import' }],
      },
    }).stats();
    const byName = new Map(queue.jobs.map((entry) => [entry.jobName, entry]));
    expect(byName.get('download.import')).toMatchObject({
      waiting: 2,
      active: 0,
      delayed: 1,
    });
    expect(byName.get('tv.regrade')).toMatchObject({ waiting: 0, active: 1, delayed: 0 });
    // The unknown name is not a JOB_NAMES member: it stays out of the
    // breakdown even though the whole-queue counts include it.
    expect(byName.has('some.other')).toBe(false);
  });

  it('lists every JOB_NAMES member in order — a job that has not run answers zeros', async () => {
    const { queue } = await service().stats();
    expect(queue.jobs).toEqual(zeroJobs());
  });

  it('merges the recorded outcomes into the per-job entries (#514)', async () => {
    const { queue } = await service({
      outcomeHashes: {
        'job-outcomes:download.import': {
          completed: '7',
          failed: '2',
          lastRunAt: '2026-12-27T23:30:00.000Z',
          lastOutcome: 'failed',
          lastDurationMs: '1500',
          lastErrorCode: '23505',
        },
      },
    }).stats();
    expect(queue.jobs.find((entry) => entry.jobName === 'download.import')).toEqual({
      jobName: 'download.import',
      waiting: 0,
      active: 0,
      delayed: 0,
      completed: 7,
      failed: 2,
      lastRunAt: '2026-12-27T23:30:00.000Z',
      lastOutcome: 'failed',
      lastDurationMs: 1500,
      lastErrorCode: '23505',
    });
    // Every other job still answers its zeros — the reading is complete.
    expect(queue.jobs).toHaveLength(Object.keys(JOB_NAMES).length);
  });
});

describe('cgroup collector (#266)', () => {
  it('reads the v2 hierarchy, µs to ms, and never asks for v1', async () => {
    const cgroup = fakeCgroup(V2_FILES);
    const { server } = await service({ cgroup }).stats();
    expect(server.cgroup).toEqual({
      // Usage minus the inactive file cache — the docker stats number.
      memoryCurrentBytes: MEMORY_AFTER_SUBTRACTION,
      memoryLimitBytes: 536_870_912,
      cpuUsageMs: 1500,
      cpuThrottledMs: 250,
    });
    // v2 answers, so the v1 fallback is never reached.
    expect(cgroup.requested).not.toContain('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  });

  it('answers a null memory limit while v2 runs unlimited, and a missing cpu.stat key', async () => {
    const { server } = await service({
      cgroupFiles: {
        ...V2_FILES,
        '/sys/fs/cgroup/memory.max': 'max',
        '/sys/fs/cgroup/cpu.stat': 'usage_usec 1500000\n',
      },
    }).stats();
    expect(server.cgroup).toEqual({
      memoryCurrentBytes: MEMORY_AFTER_SUBTRACTION,
      memoryLimitBytes: null,
      cpuUsageMs: 1500,
      cpuThrottledMs: null,
    });
  });

  it('falls back to the v1 hierarchy, nanoseconds to milliseconds', async () => {
    const cgroup = fakeCgroup(V1_FILES);
    const { server } = await service({ cgroup }).stats();
    expect(server.cgroup).toEqual({
      // usage_in_bytes minus the hierarchical total_inactive_file — the
      // fixture's smaller local inactive_file is the decoy.
      memoryCurrentBytes: MEMORY_AFTER_SUBTRACTION,
      memoryLimitBytes: 536_870_912,
      cpuUsageMs: 1500,
      cpuThrottledMs: 250,
    });
    // v2 was tried first and found wanting.
    expect(cgroup.requested[0]).toBe('/sys/fs/cgroup/memory.current');
  });

  it('answers a null memory limit for the v1 unlimited sentinel', async () => {
    const { server } = await service({
      cgroupFiles: {
        ...V1_FILES,
        '/sys/fs/cgroup/memory/memory.limit_in_bytes': '9223372036854771712',
      },
    }).stats();
    expect(server.cgroup.memoryLimitBytes).toBeNull();
  });

  it('answers nulls for every field outside a container', async () => {
    const { server } = await service().stats();
    expect(server.cgroup).toEqual({
      memoryCurrentBytes: null,
      memoryLimitBytes: null,
      cpuUsageMs: null,
      cpuThrottledMs: null,
    });
  });

  it('needs the whole v2 set — a partial hierarchy falls through to nulls', async () => {
    const { server } = await service({
      cgroupFiles: { '/sys/fs/cgroup/memory.current': '209715200' },
    }).stats();
    expect(server.cgroup).toEqual({
      memoryCurrentBytes: null,
      memoryLimitBytes: null,
      cpuUsageMs: null,
      cpuThrottledMs: null,
    });
  });

  it('needs memory.stat too — without it the hierarchy is partial, not raw', async () => {
    // The subtraction is what makes the number the docker stats one
    // (#515): a readable memory.current without memory.stat answers
    // nulls rather than the cache-inclusive figure the fix moved away
    // from.
    const { server } = await service({
      cgroupFiles: {
        '/sys/fs/cgroup/memory.current': '209715200',
        '/sys/fs/cgroup/memory.max': '536870912',
        '/sys/fs/cgroup/cpu.stat': CPU_STAT_V2,
      },
    }).stats();
    expect(server.cgroup).toEqual({
      memoryCurrentBytes: null,
      memoryLimitBytes: null,
      cpuUsageMs: null,
      cpuThrottledMs: null,
    });
  });
});

describe('the assembled reading (#266)', () => {
  it('assembles every section, valid against the response DTO', async () => {
    const response = await service({
      rowSets: POSTGRES_ROWS,
      redisInfo: INFO_REPLY,
      queueCounts: { waiting: 2, active: 1, delayed: 5, completed: 9, failed: 1 },
      cgroupFiles: V2_FILES,
    }).stats();
    expect(SYSTEM_STATS_RESPONSE_DTO.parse(response)).toEqual(response);
    expect(response).toEqual({
      postgres: {
        databaseSizeBytes: 8_421_344,
        topTables: [{ table: 'public.library_files', sizeBytes: 2_097_152 }],
        connections: 3,
        cacheHitRatio: 0.9804,
      },
      redis: {
        usedMemoryBytes: 1_234_567,
        connectedClients: 4,
        keyspaceHits: 100,
        keyspaceMisses: 7,
        opsPerSecond: 12,
      },
      queue: { waiting: 2, active: 1, delayed: 5, jobs: zeroJobs() },
      // No traffic seen yet: the traffic middleware's own zero answer.
      apiTraffic: {
        requestsPerMinute: 0,
        totalRequests: 0,
        errorRate: null,
        latency: { p50Ms: 0, p95Ms: 0, p99Ms: 0 },
        topEndpoints: [],
      },
      server: {
        process: {
          rssBytes: expect.any(Number),
          heapUsedBytes: expect.any(Number),
          heapTotalBytes: expect.any(Number),
        },
        cgroup: {
          memoryCurrentBytes: MEMORY_AFTER_SUBTRACTION,
          memoryLimitBytes: 536_870_912,
          cpuUsageMs: 1500,
          cpuThrottledMs: 250,
        },
      },
      // The fake collector's canned section, passed through untouched.
      storage: STORAGE_SECTION,
    });
    const { process } = response.server;
    expect(process.rssBytes).toBeGreaterThan(0);
    expect(process.heapUsedBytes).toBeGreaterThan(0);
    expect(process.heapTotalBytes).toBeGreaterThanOrEqual(process.heapUsedBytes);
  });

  it('reads at request time — no section is cached', async () => {
    // The counts object is captured by reference: mutating it between the
    // two readings is what a real queue's state would do.
    const counts: Record<string, number> = { waiting: 1, active: 0, delayed: 0 };
    const svc = service({ rowSets: POSTGRES_ROWS, redisInfo: INFO_REPLY, queueCounts: counts });
    const first = await svc.stats();
    counts.waiting = 7;
    const second = await svc.stats();
    expect(first.queue.waiting).toBe(1);
    expect(second.queue.waiting).toBe(7);
  });

  it('lets one failing source fail the whole reading', async () => {
    const svc = createSystemStatsService({
      db: recordingDb().db,
      redis: {
        info: async () => {
          throw new Error('redis down');
        },
        // The outcome reads keep answering: the fault is the INFO one.
        hgetall: async () => ({}),
      } as unknown as Redis,
      queues: [fakeQueue({})],
      apiTraffic: createApiTrafficMetrics(),
      storage: fakeStorage(),
      readCgroupFile: async () => null,
    });
    await expect(svc.stats()).rejects.toThrow('redis down');
  });
});