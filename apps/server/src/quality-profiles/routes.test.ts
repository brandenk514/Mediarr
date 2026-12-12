import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { createQualityProfileService } from './service.js';
import { qualityProfileRoutes, seriesProfileRoutes } from './routes.js';
import type { QualityProfileRow, QualityProfileStore } from './store.js';

const servers: Server[] = [];

/** In-memory store stand-in shared by the CRUD and series-assignment mounts. */
function createFakeStore(initial: QualityProfileRow[] = []): QualityProfileStore & {
  series: Map<string, string | null>;
} {
  const rows = [...initial];
  const series = new Map<string, string | null>();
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
        // Real UUIDs: assignment requests are validated against z.uuid().
        id: randomUUID(),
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

async function mount(store: ReturnType<typeof createFakeStore>): Promise<string> {
  const service = createQualityProfileService({ store });
  const app = express();
  app.use(express.json());
  app.use('/quality-profiles', qualityProfileRoutes({ service }));
  app.use('/tv', seriesProfileRoutes({ service }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: 'internal_error' });
  });
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

const HD_REQUEST = {
  name: 'HD',
  qualities: [
    { resolution: '1080p', source: 'web' },
    { resolution: '720p', source: 'bluray' },
  ],
  upgradeAllowed: true,
};

describe('quality-profile CRUD routes', () => {
  it('lists profiles as DTOs', async () => {
    const url = await mount(
      createFakeStore([
        {
          id: 'qp-1',
          name: 'Any',
          isDefault: true,
          qualities: [{ resolution: '1080p', source: 'web' }],
          upgradeAllowed: true,
          createdAt: new Date('2026-12-11T00:00:00Z'),
        },
      ]),
    );
    const res = await fetch(`${url}/quality-profiles`);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual([
      {
        id: 'qp-1',
        name: 'Any',
        isDefault: true,
        qualities: [{ resolution: '1080p', source: 'web' }],
        upgradeAllowed: true,
        createdAt: '2026-12-11T00:00:00.000Z',
      },
    ]);
  });

  it('creates with 201 and rejects invalid bodies with 400 invalid_request', async () => {
    const url = await mount(createFakeStore());
    const res = await fetch(`${url}/quality-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(HD_REQUEST),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; name: string };
    expect(body.name).toBe('HD');

    for (const invalid of [
      // Empty allow-list (schema min(1))
      { ...HD_REQUEST, qualities: [] },
      // Unknown resolution (schema enum)
      { ...HD_REQUEST, qualities: [{ resolution: '8k', source: 'web' }] },
      // Missing upgradeAllowed
      { name: 'X', qualities: [{ resolution: '720p', source: 'web' }] },
    ]) {
      const bad = await fetch(`${url}/quality-profiles`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(invalid),
      });
      expect(bad.status).toBe(400);
      await expect(bad.json()).resolves.toEqual({ error: 'invalid_request' });
    }
  });

  it('answers 409 name_conflict on duplicate names', async () => {
    const store = createFakeStore();
    const url = await mount(store);
    const first = await fetch(`${url}/quality-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(HD_REQUEST),
    });
    expect(first.status).toBe(201);
    const second = await fetch(`${url}/quality-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...HD_REQUEST, qualities: [{ resolution: '480p', source: 'dvd' }] }),
    });
    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toEqual({ error: 'name_conflict' });
  });

  it('rejects duplicate quality pairs with 400 duplicate_quality', async () => {
    const url = await mount(createFakeStore());
    const res = await fetch(`${url}/quality-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...HD_REQUEST,
        qualities: [
          { resolution: '720p', source: 'web' },
          { resolution: '720p', source: 'web' },
        ],
      }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'duplicate_quality' });
  });

  it('updates with 200 and 404s on unknown ids', async () => {
    const url = await mount(createFakeStore());
    const created = await fetch(`${url}/quality-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(HD_REQUEST),
    });
    const { id } = (await created.json()) as { id: string };

    const updated = await fetch(`${url}/quality-profiles/${id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...HD_REQUEST, name: 'HD+', upgradeAllowed: false }),
    });
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toMatchObject({ name: 'HD+', upgradeAllowed: false });

    const missing = await fetch(`${url}/quality-profiles/qp-9`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(HD_REQUEST),
    });
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toEqual({ error: 'not_found' });
  });

  it('deletes with 204, protects the default with 409 and 404s on unknown ids', async () => {
    const store = createFakeStore([
      {
        id: 'qp-default',
        name: 'Any',
        isDefault: true,
        qualities: [{ resolution: '1080p', source: 'web' }],
        upgradeAllowed: true,
        createdAt: new Date('2026-12-11T00:00:00Z'),
      },
    ]);
    const url = await mount(store);

    const protectedRes = await fetch(`${url}/quality-profiles/qp-default`, { method: 'DELETE' });
    expect(protectedRes.status).toBe(409);
    await expect(protectedRes.json()).resolves.toEqual({ error: 'default_protected' });

    const missing = await fetch(`${url}/quality-profiles/qp-9`, { method: 'DELETE' });
    expect(missing.status).toBe(404);

    const created = await fetch(`${url}/quality-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(HD_REQUEST),
    });
    const { id } = (await created.json()) as { id: string };
    const deleted = await fetch(`${url}/quality-profiles/${id}`, { method: 'DELETE' });
    expect(deleted.status).toBe(204);
  });
});

describe('PUT /tv/series/:seriesId/quality-profile', () => {
  it('assigns a profile and round-trips through the store', async () => {
    const store = createFakeStore();
    store.series.set('series-1', null);
    const url = await mount(store);
    const profileRes = await fetch(`${url}/quality-profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(HD_REQUEST),
    });
    const { id: profileId } = (await profileRes.json()) as { id: string };

    const res = await fetch(`${url}/tv/series/series-1/quality-profile`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ seriesId: 'series-1', profileId });
    expect(store.series.get('series-1')).toBe(profileId);
  });

  it('resets to the default with profileId null', async () => {
    const store = createFakeStore();
    store.series.set('series-1', 'qp-1');
    const url = await mount(store);
    const res = await fetch(`${url}/tv/series/series-1/quality-profile`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: null }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ seriesId: 'series-1', profileId: null });
    expect(store.series.get('series-1')).toBeNull();
  });

  it('answers 404 for unknown series and 400 for unknown profiles', async () => {
    const store = createFakeStore();
    store.series.set('series-1', null);
    const url = await mount(store);

    const unknownSeries = await fetch(`${url}/tv/series/series-9/quality-profile`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: null }),
    });
    expect(unknownSeries.status).toBe(404);
    await expect(unknownSeries.json()).resolves.toEqual({ error: 'series_not_found' });

    const unknownProfile = await fetch(`${url}/tv/series/series-1/quality-profile`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      // Valid UUID syntax, but no such profile in the store.
      body: JSON.stringify({ profileId: randomUUID() }),
    });
    expect(unknownProfile.status).toBe(400);
    await expect(unknownProfile.json()).resolves.toEqual({ error: 'unknown_profile' });
  });

  it('rejects malformed bodies with 400 invalid_request', async () => {
    const store = createFakeStore();
    store.series.set('series-1', null);
    const url = await mount(store);
    const res = await fetch(`${url}/tv/series/series-1/quality-profile`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: 'not-a-uuid' }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: 'invalid_request' });
  });
});