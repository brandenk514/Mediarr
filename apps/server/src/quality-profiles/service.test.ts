import { describe, expect, it, vi } from 'vitest';
import type { TvQuality } from '@mediarr/shared';
import {
  createQualityProfileService,
  QualityProfileError,
} from './service.js';
import type { QualityProfileRow, QualityProfileStore } from './store.js';

/** In-memory stand-in so profile validation is testable without a live Postgres. */
function createFakeStore(initial: QualityProfileRow[] = []): QualityProfileStore & {
  series: Map<string, string | null>;
} {
  const rows = [...initial];
  const series = new Map<string, string | null>();
  let nextId = 1;
  return {
    series,
    async list() {
      return [...rows];
    },
    async getById(id) {
      return rows.find((row) => row.id === id) ?? null;
    },
    async getByName(name) {
      return rows.find((row) => row.name === name) ?? null;
    },
    async getDefault() {
      return rows.find((row) => row.isDefault) ?? null;
    },
    async insert(row) {
      const created: QualityProfileRow = {
        id: `qp-${nextId++}`,
        name: row.name,
        isDefault: row.isDefault ?? false,
        qualities: row.qualities,
        upgradeAllowed: row.upgradeAllowed,
        createdAt: new Date('2026-12-11T00:00:00Z'),
      };
      rows.push(created);
      return { ...created };
    },
    async update(id, patch) {
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) return null;
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.qualities !== undefined) row.qualities = patch.qualities;
      if (patch.upgradeAllowed !== undefined) row.upgradeAllowed = patch.upgradeAllowed;
      return { ...row };
    },
    async remove(id) {
      const index = rows.findIndex((row) => row.id === id);
      if (index === -1) return false;
      rows.splice(index, 1);
      return true;
    },
    async seriesExists(seriesId) {
      return series.has(seriesId);
    },
    async getSeriesQualityProfileId(seriesId) {
      return series.get(seriesId) ?? null;
    },
    async setSeriesQualityProfileId(seriesId, profileId) {
      if (!series.has(seriesId)) return false;
      series.set(seriesId, profileId);
      return true;
    },
  };
}

function profile(id: string, overrides: Partial<QualityProfileRow> = {}): QualityProfileRow {
  return {
    id,
    name: `Profile ${id}`,
    isDefault: false,
    qualities: [{ resolution: '1080p', source: 'web' }],
    upgradeAllowed: true,
    createdAt: new Date('2026-12-11T00:00:00Z'),
    ...overrides,
  };
}

async function expectError(promise: Promise<unknown>, status: number, code: string) {
  // Resolving instead of rejecting must fail the test, not pass silently.
  let caught: unknown;
  await promise.then(
    () => {
      caught = null;
    },
    (error: unknown) => {
      caught = error;
    },
  );
  expect(caught).toBeInstanceOf(QualityProfileError);
  const profileError = caught as QualityProfileError;
  expect(profileError.status).toBe(status);
  expect(profileError.code).toBe(code);
}

describe('createQualityProfileService', () => {
  it('lists rows as DTOs with ISO timestamps', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([profile('qp-1', { name: 'HD' })]),
    });
    expect(await service.list()).toEqual([
      {
        id: 'qp-1',
        name: 'HD',
        isDefault: false,
        qualities: [{ resolution: '1080p', source: 'web' }],
        upgradeAllowed: true,
        createdAt: '2026-12-11T00:00:00.000Z',
      },
    ]);
  });

  it('creates with the requested qualities and order preserved', async () => {
    const store = createFakeStore();
    const service = createQualityProfileService({ store });
    const qualities: TvQuality[] = [
      { resolution: '1080p', source: 'bluray' },
      { resolution: '720p', source: 'web' },
    ];
    const created = await service.create({ name: 'HD', qualities, upgradeAllowed: false });
    expect(created).toMatchObject({ name: 'HD', qualities, upgradeAllowed: false, isDefault: false });
    expect(created.createdAt).toBe('2026-12-11T00:00:00.000Z');
  });

  it('rejects duplicate resolution/source pairs with 400 duplicate_quality', async () => {
    const service = createQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({
        name: 'HD',
        qualities: [
          { resolution: '1080p', source: 'web' },
          { resolution: '1080p', source: 'web' },
        ],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('rejects an empty allow-list with 400 empty_qualities', async () => {
    const service = createQualityProfileService({ store: createFakeStore() });
    await expectError(
      service.create({ name: 'HD', qualities: [], upgradeAllowed: true }),
      400,
      'empty_qualities',
    );
  });

  it('rejects a duplicate name with 409 name_conflict', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([profile('qp-1', { name: 'HD' })]),
    });
    await expectError(
      service.create({
        name: 'HD',
        qualities: [{ resolution: '720p', source: 'web' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
  });

  it('updates name, qualities and upgradeAllowed; keeps its own name', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([profile('qp-1', { name: 'HD' })]),
    });
    const updated = await service.update('qp-1', {
      name: 'HD',
      qualities: [{ resolution: '2160p', source: 'bluray' }],
      upgradeAllowed: false,
    });
    expect(updated).toMatchObject({
      id: 'qp-1',
      name: 'HD',
      qualities: [{ resolution: '2160p', source: 'bluray' }],
      upgradeAllowed: false,
    });
  });

  it('rejects updates for unknown ids, conflicting names and duplicates', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([
        profile('qp-1', { name: 'HD' }),
        profile('qp-2', { name: 'SD' }),
      ]),
    });
    await expectError(
      service.update('qp-9', {
        name: 'X',
        qualities: [{ resolution: '720p', source: 'web' }],
        upgradeAllowed: true,
      }),
      404,
      'not_found',
    );
    await expectError(
      service.update('qp-1', {
        name: 'SD',
        qualities: [{ resolution: '720p', source: 'web' }],
        upgradeAllowed: true,
      }),
      409,
      'name_conflict',
    );
    await expectError(
      service.update('qp-1', {
        name: 'HD2',
        qualities: [
          { resolution: '720p', source: 'web' },
          { resolution: '720p', source: 'web' },
        ],
        upgradeAllowed: true,
      }),
      400,
      'duplicate_quality',
    );
  });

  it('removes non-default profiles and 404s on unknown ids', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([profile('qp-1')]),
    });
    await service.remove('qp-1');
    expect(await service.list()).toHaveLength(0);
    await expectError(service.remove('qp-1'), 404, 'not_found');
  });

  it('protects the default profile from deletion with 409 default_protected', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([profile('qp-1', { name: 'Any', isDefault: true })]),
    });
    await expectError(service.remove('qp-1'), 409, 'default_protected');
    expect(await service.list()).toHaveLength(1);
  });

  it('surfaces corrupt stored qualities as a generic error (500 path)', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([profile('qp-1', { qualities: { bogus: true } })]),
    });
    await expect(service.list()).rejects.toThrow(/invalid stored qualities/);
  });
});

describe('assignSeriesProfile', () => {
  it('round-trips an assignment and a null reset', async () => {
    const store = createFakeStore([profile('qp-1')]);
    store.series.set('series-1', null);
    const service = createQualityProfileService({ store });

    expect(await service.assignSeriesProfile('series-1', 'qp-1')).toEqual({
      seriesId: 'series-1',
      profileId: 'qp-1',
    });
    expect(store.series.get('series-1')).toBe('qp-1');

    expect(await service.assignSeriesProfile('series-1', null)).toEqual({
      seriesId: 'series-1',
      profileId: null,
    });
    expect(store.series.get('series-1')).toBeNull();
  });

  it('rejects unknown series with 404 series_not_found', async () => {
    const service = createQualityProfileService({
      store: createFakeStore([profile('qp-1')]),
    });
    await expectError(service.assignSeriesProfile('series-9', 'qp-1'), 404, 'series_not_found');
    await expectError(service.assignSeriesProfile('series-9', null), 404, 'series_not_found');
  });

  it('rejects an unknown profile with 400 unknown_profile', async () => {
    const store = createFakeStore();
    store.series.set('series-1', null);
    const service = createQualityProfileService({ store });
    await expectError(service.assignSeriesProfile('series-1', 'qp-9'), 400, 'unknown_profile');
    expect(store.series.get('series-1')).toBeNull();
  });
});

describe('re-grade trigger hook (issue #110)', () => {
  function trackedService(initial: QualityProfileRow[] = []) {
    const store = createFakeStore(initial);
    store.series.set('series-1', null);
    const triggerRegrade = vi.fn(async () => 'job-1');
    const service = createQualityProfileService({ store, triggerRegrade });
    return { store, service, triggerRegrade };
  }

  it('fires after a profile update, a removal and a series assignment', async () => {
    const { service, triggerRegrade } = trackedService([profile('qp-1')]);

    await service.update('qp-1', {
      name: 'HD',
      qualities: [{ resolution: '720p', source: 'web' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).toHaveBeenCalledTimes(1);

    await service.assignSeriesProfile('series-1', 'qp-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(2);

    await service.remove('qp-1');
    expect(triggerRegrade).toHaveBeenCalledTimes(3);
  });

  it('does not fire on create or on failed mutations', async () => {
    const { service, triggerRegrade } = trackedService([profile('qp-1', { name: 'HD' })]);

    await service.create({
      name: 'SD',
      qualities: [{ resolution: '480p', source: 'dvd' }],
      upgradeAllowed: true,
    });
    expect(triggerRegrade).not.toHaveBeenCalled();

    await expectError(service.update('qp-9', {
      name: 'X',
      qualities: [{ resolution: '720p', source: 'web' }],
      upgradeAllowed: true,
    }), 404, 'not_found');
    await expectError(service.remove('qp-9'), 404, 'not_found');
    expect(triggerRegrade).not.toHaveBeenCalled();
  });

  it('never fails the mutation when the enqueue itself fails', async () => {
    const store = createFakeStore([profile('qp-1')]);
    const service = createQualityProfileService({
      store,
      triggerRegrade: async () => {
        throw new Error('redis down');
      },
    });

    // The mutation still succeeds; the failed enqueue is best-effort and
    // the manual trigger is the recovery path.
    const updated = await service.update('qp-1', {
      name: 'HD',
      qualities: [{ resolution: '720p', source: 'web' }],
      upgradeAllowed: true,
    });
    expect(updated.name).toBe('HD');
  });
});