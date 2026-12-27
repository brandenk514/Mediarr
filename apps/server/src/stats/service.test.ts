import type { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import type { ModuleRegistry } from '../modules/registry.js';
import type { ModuleVisibilityStore } from '../modules/visibility.js';
import {
  STATS_OVERVIEW_CACHE_KEY,
  STATS_OVERVIEW_CACHE_TTL_SECONDS,
  createStatsService,
  statsOverviewCacheKey,
} from './service.js';
import type { StatsModuleId, StatsModuleRows, StatsLibraryRow, StatsStore } from './store.js';

/**
 * The engine's assembly rules (#510) against fake seams: the percent
 * formula, the six-month zero-fill, the quality labels and their merge, the
 * pipeline's failed-grab exclusions, the hidden-module drop-out, the
 * admin-only libraries section and the best-effort Redis cache. No live
 * Postgres and no live Redis.
 */

const NOW = new Date('2026-12-25T12:00:00Z');

function rows(overrides: Partial<StatsModuleRows> = {}): StatsModuleRows {
  return {
    counts: { have: 0, missing: 0, monitored: 0, titles: 0, unmatched: 0, titlesWithoutYear: 0 },
    months: [],
    decades: [],
    quality: [],
    grabs: [],
    imports: [],
    ...overrides,
  };
}

const TV_ROWS = rows({
  counts: { have: 27, missing: 5, monitored: 32, titles: 10, unmatched: 1, titlesWithoutYear: 2 },
  months: [
    { month: '2026-12', count: 3 },
    { month: '2026-10', count: 6 },
  ],
  decades: [
    { decade: 2020, count: 4 },
    { decade: 1990, count: 3 },
  ],
  quality: [
    { quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' }, count: 28 },
    { quality: null, count: 1 },
    { quality: { resolution: '1080p', source: 'web', gradedFrom: 'filename' }, count: 2 },
  ],
  grabs: [
    { status: 'imported', count: 33, bytes: 1000, unknownSize: 0 },
    { status: 'sent', count: 4, bytes: 500, unknownSize: 2 },
    { status: 'failed', count: 3, bytes: 9999, unknownSize: 9 },
  ],
  imports: [
    { status: 'imported', count: 30, filesImported: 120, filesSkipped: 5 },
    { status: 'failed', count: 2, filesImported: 0, filesSkipped: 0 },
  ],
});

const MOVIES_LIBRARY: StatsLibraryRow = {
  name: 'Movies',
  moduleId: 'movies',
  lastSyncAt: new Date('2026-12-20T08:00:00Z'),
  itemCount: 3,
};

interface FakeStore extends StatsStore {
  calls: Array<{ moduleId: StatsModuleId; now: Date; windowStart: Date; monthStart: Date }>;
}

function fakeStore(
  byModule: Partial<Record<StatsModuleId, StatsModuleRows>>,
  unattributed: StatsModuleRows['imports'] = [],
  libraries: StatsLibraryRow[] = [MOVIES_LIBRARY],
): FakeStore {
  const store: FakeStore = {
    calls: [],
    async moduleStats(moduleId, now, windowStart, monthStart) {
      store.calls.push({ moduleId, now, windowStart, monthStart });
      // eslint-disable-next-line security/detect-object-injection -- fixed test-fixture record keyed by a typed module id, never input
      return byModule[moduleId] ?? rows();
    },
    async unattributedImports() {
      return unattributed;
    },
    async libraries() {
      return libraries;
    },
  };
  return store;
}

function fakeRedis() {
  const data = new Map<string, string>();
  const sets: Array<{ key: string; value: string; ttl: number }> = [];
  const redis = {
    data,
    sets,
    async get(key: string) {
      return data.get(key) ?? null;
    },
    async set(key: string, value: string, _mode: string, ttl: number) {
      data.set(key, value);
      sets.push({ key, value, ttl });
      return 'OK';
    },
  };
  return { redis: redis as unknown as Redis, data, sets };
}

function fakeRegistry(ids: StatsModuleId[]): ModuleRegistry {
  return {
    list: () => ids.map((id) => ({ id, name: id, description: '', path: `/api/v1/modules/${id}` })),
  } as unknown as ModuleRegistry;
}

function fakeVisibility(hidden: string[]): ModuleVisibilityStore {
  return { async getHidden() { return [...hidden]; } } as unknown as ModuleVisibilityStore;
}

function serviceFor(
  store: FakeStore,
  redis: Redis,
  hidden: string[] = [],
  ids: StatsModuleId[] = ['tv', 'movies', 'music', 'books'],
) {
  return createStatsService({
    store,
    redis,
    registry: fakeRegistry(ids),
    visibility: fakeVisibility(hidden),
    now: () => NOW,
  });
}

describe('stats service — overview assembly (#510)', () => {
  it('shapes one shared stat set per visible module', async () => {
    const store = fakeStore({ tv: TV_ROWS });
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis).overview(true);

    expect(response.modules).toHaveLength(4);
    const tv = response.modules[0];
    expect(tv).toMatchObject({
      moduleId: 'tv',
      unit: 'episodes',
      have: 27,
      missing: 5,
      // floor(27 / 32 * 100) — rounding down keeps 100 for "nothing missing".
      percent: 84,
      monitored: 32,
      titles: 10,
      unmatched: 1,
      titlesWithoutYear: 2,
    });
    // The six-month chart is zero-filled and oldest first.
    expect(tv?.addedPerMonth).toEqual([
      { month: '2026-07', count: 0 },
      { month: '2026-08', count: 0 },
      { month: '2026-09', count: 0 },
      { month: '2026-10', count: 6 },
      { month: '2026-11', count: 0 },
      { month: '2026-12', count: 3 },
    ]);
    expect(tv?.decades).toEqual([
      { decade: 1990, count: 3 },
      { decade: 2020, count: 4 },
    ]);
    // Same label twice merges; the unparseable slot is the ungraded group
    // (the shared constant's lowercase label — the page capitalizes it).
    expect(tv?.quality).toEqual([
      { label: '1080p Web', count: 30 },
      { label: 'ungraded', count: 1 },
    ]);
    // Failed grabs leave the size figures out; the counts still split the total.
    expect(tv?.pipeline).toEqual({
      grabbed: 40,
      imported: 33,
      downloading: 4,
      failed: 3,
      grabbedBytes: 1500,
      grabbedUnknownSize: 2,
      imports: { succeeded: 30, failed: 2, filesImported: 120, filesSkipped: 5 },
    });
    // A module with nothing to count answers a null percent, not a zero.
    expect(response.modules[1]?.percent).toBeNull();
  });

  it('floors the percent from multiplied integer math (#628 review)', async () => {
    // 29 / 50 * 100 is 57.999… in floating point and floors to 57; the
    // multiply-first formula keeps every figure exact.
    const state = (have: number, missing: number) =>
      rows({
        counts: { have, missing, monitored: 0, titles: 0, unmatched: 0, titlesWithoutYear: 0 },
      });
    const store = fakeStore({
      tv: state(58, 42),
      movies: state(29, 21),
      music: state(29, 71),
      books: state(57, 43),
    });
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis).overview(true);
    expect(response.modules.map((mod) => mod.percent)).toEqual([58, 58, 29, 57]);
  });

  it('labels music formats with their bitrate and books by format', async () => {
    const store = fakeStore({
      music: rows({
        quality: [
          { quality: { format: 'mp3', bitrateKbps: 320, gradedFrom: 'filename' }, count: 3 },
          { quality: { format: 'flac', bitrateKbps: null, gradedFrom: 'filename' }, count: 112 },
          { quality: { format: 'opus', bitrateKbps: null, gradedFrom: 'filename' }, count: 1 },
        ],
      }),
      books: rows({
        quality: [{ quality: { format: 'epub', gradedFrom: 'filename' }, count: 6 }],
      }),
    });
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis).overview(true);
    const music = response.modules.find((mod) => mod.moduleId === 'music');
    const books = response.modules.find((mod) => mod.moduleId === 'books');
    expect(music?.quality).toEqual([
      { label: 'FLAC', count: 112 },
      { label: 'MP3 320', count: 3 },
      { label: 'OPUS', count: 1 },
    ]);
    expect(books?.quality).toEqual([{ label: 'EPUB', count: 6 }]);
  });

  it('drops hidden modules from the overview and its totals (#510)', async () => {
    const store = fakeStore({ tv: TV_ROWS, music: TV_ROWS });
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis, ['music']).overview(true);
    expect(response.modules.map((mod) => mod.moduleId)).toEqual(['tv', 'movies', 'books']);
    // The hidden module's pipeline never reaches the totals.
    expect(response.totals.grabbed).toBe(40);
    expect(store.calls.map((call) => call.moduleId)).toEqual(['tv', 'movies', 'books']);
  });

  it('sums totals across visible modules plus the unattributed imports', async () => {
    const store = fakeStore(
      { tv: TV_ROWS },
      [{ status: 'imported', count: 1, filesImported: 3, filesSkipped: 0 }],
    );
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis).overview(true);
    expect(response.totals).toEqual({
      grabbed: 40,
      imported: 33,
      downloading: 4,
      failed: 3,
      grabbedBytes: 1500,
      grabbedUnknownSize: 2,
      imports: { succeeded: 31, failed: 2, filesImported: 123, filesSkipped: 5 },
    });
  });

  it('maps library sync freshness for admins and shares one window across modules', async () => {
    const store = fakeStore({});
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis).overview(true);
    expect(response.libraries).toEqual([
      { name: 'Movies', moduleId: 'movies', lastSyncAt: '2026-12-20T08:00:00.000Z', itemCount: 3 },
    ]);
    const first = store.calls[0];
    expect(first?.now).toEqual(NOW);
    expect(first?.windowStart).toEqual(new Date(NOW.getTime() - 30 * 24 * 60 * 60 * 1000));
    expect(first?.monthStart).toEqual(new Date(Date.UTC(2026, 6, 1)));
    expect(store.calls.every((call) => call.windowStart.getTime() === first?.windowStart.getTime())).toBe(true);
  });

  it('answers an empty library list to users who are not admins (#628 review)', async () => {
    const store = fakeStore({});
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis).overview(false);
    // Library topology is infrastructure configuration — the /libraries
    // route is admin-only — so it does not reach every signed-in user.
    expect(response.libraries).toEqual([]);
    // The module stats still answer: they are user content.
    expect(response.modules).toHaveLength(4);
  });

  it('leaves libraries of hidden modules out of the overview (#628 review)', async () => {
    const store = fakeStore({}, [], [
      { name: 'Movies', moduleId: 'movies', lastSyncAt: null, itemCount: 3 },
      { name: 'Music', moduleId: 'music', lastSyncAt: null, itemCount: 5 },
      { name: 'Unmatched section', moduleId: null, lastSyncAt: null, itemCount: 0 },
    ]);
    const { redis } = fakeRedis();
    const response = await serviceFor(store, redis, ['music']).overview(true);
    // The hidden module's library drops out with it; a library mapped to
    // no module hides no module and stays.
    expect(response.libraries.map((library) => library.name)).toEqual([
      'Movies',
      'Unmatched section',
    ]);
  });
});

describe('stats service — the Redis cache', () => {
  it('fills the cache and serves the second call from it', async () => {
    const store = fakeStore({ tv: TV_ROWS });
    const { redis, sets } = fakeRedis();
    const service = serviceFor(store, redis);
    const first = await service.overview(true);
    expect(sets).toHaveLength(1);
    expect(sets[0]?.key).toBe(STATS_OVERVIEW_CACHE_KEY);
    expect(sets[0]?.ttl).toBe(STATS_OVERVIEW_CACHE_TTL_SECONDS);
    const callsAfterFirst = store.calls.length;
    const second = await service.overview(true);
    expect(store.calls).toHaveLength(callsAfterFirst);
    expect(second).toEqual(first);
  });

  it('treats a corrupt cache entry as a miss', async () => {
    const store = fakeStore({ tv: TV_ROWS });
    const { redis, data } = fakeRedis();
    const service = serviceFor(store, redis);
    await service.overview(true);
    const callsAfterFirst = store.calls.length;
    data.set(STATS_OVERVIEW_CACHE_KEY, '{not-json');
    await service.overview(true);
    expect(store.calls.length).toBe(callsAfterFirst * 2);
  });

  it('applies the role after the cache read: a cached admin response loses its libraries for others', async () => {
    const store = fakeStore({});
    const { redis } = fakeRedis();
    const service = serviceFor(store, redis);
    const adminResponse = await service.overview(true);
    expect(adminResponse.libraries).toHaveLength(1);
    const callsAfterFirst = store.calls.length;
    const userResponse = await service.overview(false);
    // The cached entry is shared between users — no recompute — but the
    // admin-only section empties for the non-admin caller.
    expect(store.calls).toHaveLength(callsAfterFirst);
    expect(userResponse.libraries).toEqual([]);
    expect(adminResponse.libraries).toHaveLength(1);
  });

  it('misses the cache when the hidden list changes (#628 review)', async () => {
    const store = fakeStore({ tv: TV_ROWS, music: TV_ROWS });
    const { redis, sets } = fakeRedis();
    const hidden: string[] = [];
    const service = createStatsService({
      store,
      redis,
      registry: fakeRegistry(['tv', 'movies', 'music', 'books']),
      visibility: fakeVisibility(hidden),
      now: () => NOW,
    });
    await service.overview(true);
    expect(sets).toHaveLength(1);
    expect(sets[0]?.key).toBe(STATS_OVERVIEW_CACHE_KEY);
    hidden.push('music');
    const response = await service.overview(true);
    // The hidden list rides in the cache key: the stale entry misses
    // instead of keeping the just-hidden module in the overview until the
    // TTL expires.
    expect(sets).toHaveLength(2);
    expect(sets[1]?.key).toBe(statsOverviewCacheKey(['music']));
    expect(sets[1]?.key).toBe(`${STATS_OVERVIEW_CACHE_KEY}:["music"]`);
    expect(response.modules.map((mod) => mod.moduleId)).toEqual(['tv', 'movies', 'books']);
  });
});