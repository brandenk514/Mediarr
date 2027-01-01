/** The settings are kept in Postgres, so this needs one, as in CI. */
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema } from '@mediarr/db';
import { DEFAULT_PLAYBACK_SETTINGS } from '@mediarr/shared';
import { openTestDatabase } from '../library-scan/test-stores.js';
import {
  createPlaybackSettingsStore,
  PLAYBACK_SETTINGS_KEY,
  playbackSettingsRoutes,
} from './settings.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)('the limits on converting', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let server: Server;
  let address: string;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    const app = express();
    app.use(express.json());
    app.use(playbackSettingsRoutes(createPlaybackSettingsStore(database.db)));
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  }, 60_000);
  afterAll(async () => {
    server?.close();
    await database?.close();
  });

  const put = (body: unknown) =>
    fetch(address, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const read = async () => (await fetch(address)).json();

  it('keeps what an admin chose, and refuses what makes no sense', async () => {
    await expect(read()).resolves.toEqual(DEFAULT_PLAYBACK_SETTINGS);
    for (const chosen of [
      { maxVideos: 4, maxDiskGb: 50, hardware: 'nvidia' },
      { maxVideos: 1, maxDiskGb: 5, hardware: 'none' },
    ]) {
      expect((await put(chosen)).status).toBe(200);
      await expect(read()).resolves.toEqual(chosen);
    }
    for (const wrong of [
      {},
      { maxVideos: 0, maxDiskGb: 5 },
      { maxVideos: 1, maxDiskGb: 1.5 },
      { maxVideos: 1, maxDiskGb: 5, hardware: 'abacus' },
    ]) {
      expect((await put(wrong)).status).toBe(400);
    }
    await expect(read()).resolves.toEqual({ maxVideos: 1, maxDiskGb: 5, hardware: 'none' });
  });

  it('reads what was stored before there was a choice of hardware', async () => {
    await database.db
      .insert(schema.settings)
      .values({ key: PLAYBACK_SETTINGS_KEY, value: { maxVideos: 3, maxDiskGb: 7 } })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: { maxVideos: 3, maxDiskGb: 7 } } });
    await expect(read()).resolves.toEqual({ maxVideos: 3, maxDiskGb: 7, hardware: 'none' });
  });

  it('uses the defaults instead of something damaged', async () => {
    await database.db
      .insert(schema.settings)
      .values({ key: PLAYBACK_SETTINGS_KEY, value: 'x' })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: 'x' } });
    await expect(read()).resolves.toEqual(DEFAULT_PLAYBACK_SETTINGS);
  });
});
