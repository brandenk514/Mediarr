import { type MediarrDb, schema } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LIBRARY_SCAN_SETTINGS, type LibraryScanSettings } from '@mediarr/shared';
import {
  LIBRARY_SCAN_SETTINGS_KEY,
  createLibraryScanSettingsStore,
  mergeSettingsUpdate,
} from './settings.js';

/**
 * The SQL behind the scan settings (#647). Same recording-driver harness as
 * the backup schedule's tests (#570): a driver that records each query and
 * answers with the rows a test presets — positional, the way a Postgres
 * result set arrives.
 */
function recordingDb(rows: unknown[][] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params: params as unknown[] });
      return { rows };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const STORED: LibraryScanSettings = {
  schedule: { enabled: false, frequency: 'weekly', time: '03:15', dayOfWeek: 2 },
  watch: { enabled: false },
};

describe('library scan settings store (#647)', () => {
  it('reads the settings from the settings table by its key', async () => {
    const { db, queries } = recordingDb([[STORED]]);
    await expect(createLibraryScanSettingsStore(db).getSettings()).resolves.toEqual(STORED);
    expect(queries[0]?.sql).toMatch(/select .* from "settings" where .*"key" = \$1/);
    expect(queries[0]?.params[0]).toBe(LIBRARY_SCAN_SETTINGS_KEY);
  });

  it('answers the default settings when none is stored', async () => {
    const { db } = recordingDb([]);
    await expect(createLibraryScanSettingsStore(db).getSettings()).resolves.toEqual(
      DEFAULT_LIBRARY_SCAN_SETTINGS,
    );
  });

  it('reads a corrupted row as the defaults instead of failing boot', async () => {
    // The schedule and the watching drive the server's behaviour (#647): a
    // stale or hand-edited row must not brick the settings endpoint or boot,
    // the way the backup schedule's corrupted row reads as "off" (#570).
    for (const value of [
      { schedule: 'yes' },
      { schedule: { enabled: 'yes', frequency: 'daily', time: '04:00', dayOfWeek: 0 } },
      { schedule: { enabled: true, frequency: 'hourly', time: '04:00', dayOfWeek: 0 } },
      { schedule: { enabled: true, frequency: 'daily', time: '99:99', dayOfWeek: 0 } },
      { schedule: { enabled: true, frequency: 'daily', time: '04:00', dayOfWeek: 7 } },
      { watch: { enabled: 1 } },
      {},
      null,
      42,
      'nope',
    ]) {
      const { db } = recordingDb([[value]]);
      await expect(createLibraryScanSettingsStore(db).getSettings()).resolves.toEqual(
        DEFAULT_LIBRARY_SCAN_SETTINGS,
      );
    }
  });

  it('hands out a copy of the defaults, never the shared object', async () => {
    const { db } = recordingDb([]);
    const store = createLibraryScanSettingsStore(db);
    const first = await store.getSettings();
    first.schedule.time = '09:00';
    first.watch.enabled = false;
    // Mutating one answer must not leak into the next, or into any other
    // reader of DEFAULT_LIBRARY_SCAN_SETTINGS.
    await expect(store.getSettings()).resolves.toEqual(DEFAULT_LIBRARY_SCAN_SETTINGS);
  });

  it('stores the settings as an upsert on its settings key', async () => {
    const { db, queries } = recordingDb([]);
    await createLibraryScanSettingsStore(db).setSettings(STORED);
    const sql = queries[0]?.sql ?? '';
    expect(sql).toMatch(/insert into "settings"/);
    // A second write must update the one row, not die on the primary key.
    expect(sql).toMatch(/on conflict \("key"\) do update set/);
    expect(queries[0]?.params[0]).toBe(LIBRARY_SCAN_SETTINGS_KEY);
    expect(queries[0]?.params).toContain(JSON.stringify(STORED));
  });
});

describe('mergeSettingsUpdate (#647)', () => {
  it('keeps the stored values for omitted fields', () => {
    expect(mergeSettingsUpdate(STORED, { watch: { enabled: true } })).toEqual({
      ...STORED,
      watch: { enabled: true },
    });
    expect(mergeSettingsUpdate(STORED, {})).toEqual(STORED);
    expect(
      mergeSettingsUpdate(STORED, {
        schedule: { enabled: true, frequency: 'every12hours' },
      }),
    ).toEqual({
      schedule: { enabled: true, frequency: 'every12hours', time: '03:15', dayOfWeek: 2 },
      watch: { enabled: false },
    });
  });

  it('re-validates the merge, so a corrupt stored row cannot ride through', () => {
    // The route validates the request and the store validates on read, but
    // the merge is the last gate before the row is written: an invalid
    // current value throws instead of being stored back.
    const corrupt = {
      ...STORED,
      schedule: { ...STORED.schedule, time: '99:99' },
    } as LibraryScanSettings;
    expect(() => mergeSettingsUpdate(corrupt, {})).toThrow();
  });
});