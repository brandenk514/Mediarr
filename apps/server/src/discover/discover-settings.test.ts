/** The settings and choices are kept in Postgres, so this needs one, as in CI. */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { schema } from '@mediarr/db';
import {
  DEFAULT_DISCOVER_SETTINGS,
  type DiscoverPreferences,
  type DiscoverSettings,
} from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createMovieSettingsStore } from '../movie-settings/store.js';
import { discoverPreferencesRoutes, discoverSettingsRoutes } from './routes.js';
import {
  createDiscoverSettingsStore,
  DISCOVER_PREFERENCES_KEY,
  DISCOVER_SETTING_KEYS,
  type DiscoverSettingsStore,
} from './settings.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

const NOTHING_CHOSEN: DiscoverPreferences = {
  releaseRegion: null,
  streamingRegion: null,
  languages: null,
};
const CHOSEN: DiscoverSettings = {
  releaseRegion: 'DE',
  streamingRegion: 'AT',
  languages: ['de', 'en'],
  hideInLibrary: true,
  hideRequested: false,
};

describe.skipIf(databaseUrl === undefined)('what Discover shows (#522)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let store: DiscoverSettingsStore;
  let server: Server;
  let base: string;
  let anna: string;
  let ben: string;

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    store = createDiscoverSettingsStore(database.db);
    const users = await database.db
      .insert(schema.users)
      .values(['anna', 'ben'].map((username) => ({ username, passwordHash: 'x' })))
      .returning({ id: schema.users.id });
    [anna, ben] = users.map(({ id }) => id) as [string, string];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const userId = req.get('x-user');
      if (userId !== undefined) req.session = { userId } as SessionData;
      next();
    });
    app.use('/settings', discoverSettingsRoutes(store));
    app.use('/preferences', discoverPreferencesRoutes(store));
    server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(async () => {
    server?.close();
    await database?.close();
  });
  beforeEach(async () => {
    await database.db.delete(schema.settings);
    await database.db.delete(schema.userPreferences);
  });

  async function call(path: string, userId: string | null, body?: unknown) {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'PUT',
      headers: { 'content-type': 'application/json', ...(userId !== null && { 'x-user': userId }) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  }

  it('keeps what an admin chose', async () => {
    expect((await call('/settings', anna)).body).toEqual(DEFAULT_DISCOVER_SETTINGS);
    for (const settings of [CHOSEN, DEFAULT_DISCOVER_SETTINGS, CHOSEN]) {
      expect(await call('/settings', anna, settings)).toEqual({ status: 200, body: settings });
      expect((await call('/settings', anna)).body).toEqual(settings);
    }
  });

  it('shares the region for release dates with the movies (#519)', async () => {
    const movies = createMovieSettingsStore(database.db);
    await movies.setReleaseDateCountry('FR');
    expect((await store.get()).releaseRegion).toBe('FR');
    await store.set(CHOSEN);
    await expect(movies.getSettings()).resolves.toEqual({ releaseDateCountry: 'DE' });
  });

  it('refuses unknown codes, and changes nothing then', async () => {
    await store.set(CHOSEN);
    for (const wrong of [
      { releaseRegion: 'UK' },
      { releaseRegion: 'de' },
      { streamingRegion: 'XX' },
      { streamingRegion: null },
      { languages: ['de', 'xx'] },
      { languages: ['DE'] },
      { languages: null },
      { hideInLibrary: 'yes' },
    ]) {
      const answer = await call('/settings', anna, { ...CHOSEN, ...wrong });
      expect(answer, JSON.stringify(wrong)).toEqual({ status: 400, body: { error: 'invalid_request' } });
    }
    for (const wrong of [{ releaseRegion: 'UK' }, { streamingRegion: '' }, { languages: ['zz'] }]) {
      expect((await call('/preferences', anna, { ...NOTHING_CHOSEN, ...wrong })).status).toBe(400);
    }
    await expect(store.get()).resolves.toEqual(CHOSEN);
    await expect(store.preferences(anna)).resolves.toEqual(NOTHING_CHOSEN);
  });

  it("puts a user's own choice before the admin's, for that user alone", async () => {
    await store.set(CHOSEN);
    const own = { releaseRegion: 'GB', streamingRegion: null, languages: ['ko', 'ja', 'ko'] };
    expect(await call('/preferences', anna, own)).toEqual({
      status: 200,
      body: { own: { ...own, languages: ['ja', 'ko'] }, defaults: CHOSEN },
    });
    await expect(store.forUser(anna)).resolves.toEqual({
      ...CHOSEN,
      releaseRegion: 'GB',
      languages: ['ja', 'ko'],
    });
    await expect(store.forUser(ben)).resolves.toEqual(CHOSEN);
    expect((await call('/preferences', ben)).body).toEqual({ own: NOTHING_CHOSEN, defaults: CHOSEN });

    // What they did not choose follows the admin, and so does what they take back.
    await store.set({ ...CHOSEN, streamingRegion: 'CH' });
    expect((await store.forUser(anna)).streamingRegion).toBe('CH');
    await call('/preferences', anna, NOTHING_CHOSEN);
    await expect(store.forUser(anna)).resolves.toEqual({ ...CHOSEN, streamingRegion: 'CH' });
  });

  it('takes all languages for a choice too', async () => {
    await store.set(CHOSEN);
    await call('/preferences', anna, { ...NOTHING_CHOSEN, languages: [] });
    expect((await store.forUser(anna)).languages).toEqual([]);
  });

  it('answers nobody who is not signed in', async () => {
    expect((await call('/preferences', null)).status).toBe(401);
    expect((await call('/preferences', null, NOTHING_CHOSEN)).status).toBe(401);
  });

  it('falls back for a damaged value or an unknown code, and keeps the others', async () => {
    await store.set(CHOSEN);
    await database.db.insert(schema.userPreferences).values({
      userId: anna,
      key: DISCOVER_PREFERENCES_KEY,
      value: { releaseRegion: 'UK', streamingRegion: 'CH', languages: 'de' },
    });
    await expect(store.forUser(anna)).resolves.toEqual({ ...CHOSEN, streamingRegion: 'CH' });

    await database.db.delete(schema.settings);
    await database.db.insert(schema.settings).values([
      { key: DISCOVER_SETTING_KEYS.releaseRegion, value: 'UK' },
      { key: DISCOVER_SETTING_KEYS.languages, value: ['xx'] },
      { key: DISCOVER_SETTING_KEYS.hideRequested, value: true },
    ]);
    await expect(store.get()).resolves.toEqual({ ...DEFAULT_DISCOVER_SETTINGS, hideRequested: true });
  });
});
