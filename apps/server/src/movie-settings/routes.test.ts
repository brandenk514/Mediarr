import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { MovieSettingsDto } from '@mediarr/shared';
import { movieSettingsRoutes } from './routes.js';
import type { MovieSettingsStore } from './store.js';

const servers: Server[] = [];

/** A settings store that keeps its value in memory, like the real one. */
function fakeStore(initial: MovieSettingsDto): MovieSettingsStore {
  const state = { current: initial };
  return {
    getSettings: vi.fn(async () => state.current),
    setReleaseDateCountry: vi.fn(async (country: string) => {
      state.current = { releaseDateCountry: country };
    }),
  };
}

async function mount(store: MovieSettingsStore): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use('/movies', movieSettingsRoutes({ store }));
  const server = app.listen(0, '127.0.0.1');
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

async function put(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/movies/settings`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('movie settings routes (#519)', () => {
  it('answers the stored release-date country', async () => {
    const base = await mount(fakeStore({ releaseDateCountry: 'US' }));
    const response = await fetch(`${base}/movies/settings`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ releaseDateCountry: 'US' });
  });

  it('stores a changed country and answers it (#519)', async () => {
    const store = fakeStore({ releaseDateCountry: 'US' });
    const base = await mount(store);
    const response = await put(base, { releaseDateCountry: 'DE' });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ releaseDateCountry: 'DE' });
    expect(store.setReleaseDateCountry).toHaveBeenCalledWith('DE');
    // The next read reflects the write.
    const read = await fetch(`${base}/movies/settings`);
    await expect(read.json()).resolves.toEqual({ releaseDateCountry: 'DE' });
  });

  it('rejects anything that is not a country code without writing', async () => {
    const store = fakeStore({ releaseDateCountry: 'US' });
    const base = await mount(store);

    for (const body of [
      { releaseDateCountry: 'de' },
      { releaseDateCountry: 'USA' },
      // Well-formed, but no country: TMDB knows the UK as GB, so a refresh
      // would find no dates and clear every stored one.
      { releaseDateCountry: 'UK' },
      { releaseDateCountry: 'XX' },
      { releaseDateCountry: 1 },
      { releaseDateCountry: '' },
    ]) {
      const response = await put(base, body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'invalid_request' });
    }
    expect(store.setReleaseDateCountry).not.toHaveBeenCalled();
  });

  it('treats an empty body as a read: the stored value stands (#519)', async () => {
    const store = fakeStore({ releaseDateCountry: 'GB' });
    const base = await mount(store);
    const response = await put(base, {});

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ releaseDateCountry: 'GB' });
    expect(store.setReleaseDateCountry).not.toHaveBeenCalled();
  });
});