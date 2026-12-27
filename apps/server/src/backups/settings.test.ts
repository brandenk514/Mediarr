import { type MediarrDb, schema } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_BACKUP_SCHEDULE, type BackupSchedule } from '@mediarr/shared';
import {
  BACKUP_LAST_SCHEDULED_RUN_KEY,
  BACKUP_SCHEDULE_CHANGED_AT_KEY,
  BACKUP_SCHEDULE_KEY,
  createBackupScheduleStore,
  mergeScheduleUpdate,
} from './settings.js';

/**
 * The SQL behind the schedule settings. Same recording-driver harness as
 * the last-result store's tests (#568): a driver that records each query
 * and answers with the rows a test presets — positional, the way a Postgres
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

const STORED: BackupSchedule = {
  enabled: true,
  frequency: 'weekly',
  time: '04:30',
  dayOfWeek: 2,
  keep: 3,
};

describe('backup schedule store (#570)', () => {
  it('reads the schedule from the settings table by its key', async () => {
    const { db, queries } = recordingDb([[STORED]]);
    await expect(createBackupScheduleStore(db).getSchedule()).resolves.toEqual(STORED);
    expect(queries[0]?.sql).toMatch(/select .* from "settings" where .*"key" = \$1/);
    expect(queries[0]?.params[0]).toBe(BACKUP_SCHEDULE_KEY);
  });

  it('answers the default schedule when none is stored', async () => {
    const { db } = recordingDb([]);
    await expect(createBackupScheduleStore(db).getSchedule()).resolves.toEqual(
      DEFAULT_BACKUP_SCHEDULE,
    );
  });

  it('reads a corrupted row as the default instead of failing startup', async () => {
    // The schedule drives boot (#570): a stale or hand-edited row must not
    // brick the server — the status store's leniency (#568), applied.
    for (const value of [{ enabled: 'yes' }, { keep: 0 }, null, 42, 'nope']) {
      const { db } = recordingDb([[value]]);
      await expect(createBackupScheduleStore(db).getSchedule()).resolves.toEqual(
        DEFAULT_BACKUP_SCHEDULE,
      );
    }
  });

  it('hands out a copy of the default, never the shared object', async () => {
    const { db } = recordingDb([]);
    const store = createBackupScheduleStore(db);
    const first = await store.getSchedule();
    first.enabled = true;
    first.keep = 99;
    // Mutating one answer must not leak into the next, or into any other
    // reader of DEFAULT_BACKUP_SCHEDULE.
    await expect(store.getSchedule()).resolves.toEqual(DEFAULT_BACKUP_SCHEDULE);
  });

  it('stores the schedule as an upsert on its settings key', async () => {
    const { db, queries } = recordingDb([]);
    await createBackupScheduleStore(db).setSchedule(STORED);
    const sql = queries[0]?.sql ?? '';
    expect(sql).toMatch(/insert into "settings"/);
    // A second write must update the one row, not die on the primary key.
    expect(sql).toMatch(/on conflict \("key"\) do update set/);
    expect(queries[0]?.params[0]).toBe(BACKUP_SCHEDULE_KEY);
    expect(queries[0]?.params).toContain(JSON.stringify(STORED));
  });

  it('stamps the turn-on/change moment on every schedule write', async () => {
    // #570 review: the boot catch-up measures a missed slot from the later
    // of this stamp and the last scheduled run — without the stamp, a
    // schedule that never ran finds no floor and its first backup is lost.
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-26T10:00:00.000Z'));
      const { db, queries } = recordingDb([]);
      await createBackupScheduleStore(db).setSchedule(STORED);
      expect(queries[1]?.sql).toMatch(/insert into "settings"/);
      expect(queries[1]?.params[0]).toBe(BACKUP_SCHEDULE_CHANGED_AT_KEY);
      // The value column is jsonb: drizzle sends the string JSON-encoded.
      expect(queries[1]?.params).toContain(JSON.stringify('2026-12-26T10:00:00.000Z'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the stored row strictly, and corruption or absence as null', async () => {
    const { db } = recordingDb([[STORED]]);
    await expect(createBackupScheduleStore(db).getStoredSchedule()).resolves.toEqual(STORED);
    // The default is NOT a stored row: retention skips on the null instead
    // of trimming to a keep count nobody chose (#570 review).
    for (const value of [{ enabled: 'yes' }, { keep: 0 }, null, 42, 'nope']) {
      const { db: bad } = recordingDb([[value]]);
      await expect(createBackupScheduleStore(bad).getStoredSchedule()).resolves.toBeNull();
    }
    const { db: empty } = recordingDb([]);
    await expect(createBackupScheduleStore(empty).getStoredSchedule()).resolves.toBeNull();
  });

  it('reads the schedule change marker, and garbage as no marker', async () => {
    const at = '2026-12-26T10:00:00.000Z';
    const { db } = recordingDb([[at]]);
    await expect(createBackupScheduleStore(db).getScheduleChangedAt()).resolves.toBe(at);
    for (const value of ['not-a-date', 42, null, { at }]) {
      const { db: bad } = recordingDb([[value]]);
      await expect(createBackupScheduleStore(bad).getScheduleChangedAt()).resolves.toBeNull();
    }
    const { db: empty } = recordingDb([]);
    await expect(createBackupScheduleStore(empty).getScheduleChangedAt()).resolves.toBeNull();
  });

  it('reads the last scheduled run, and garbage as no run', async () => {
    const at = '2026-12-26T03:05:00.000Z';
    const { db } = recordingDb([[at]]);
    await expect(createBackupScheduleStore(db).getLastScheduledRun()).resolves.toBe(at);
    for (const value of ['not-a-date', 42, null, { at }]) {
      const { db: bad } = recordingDb([[value]]);
      await expect(createBackupScheduleStore(bad).getLastScheduledRun()).resolves.toBeNull();
    }
    const { db: empty } = recordingDb([]);
    await expect(createBackupScheduleStore(empty).getLastScheduledRun()).resolves.toBeNull();
  });

  it('stores the last scheduled run as an upsert on its key', async () => {
    const { db, queries } = recordingDb([]);
    await createBackupScheduleStore(db).setLastScheduledRun('2026-12-26T03:05:00.000Z');
    const sql = queries[0]?.sql ?? '';
    expect(sql).toMatch(/insert into "settings"/);
    expect(sql).toMatch(/on conflict \("key"\) do update set/);
    expect(queries[0]?.params[0]).toBe(BACKUP_LAST_SCHEDULED_RUN_KEY);
    // The value column is jsonb: drizzle sends the string JSON-encoded.
    expect(queries[0]?.params).toContain(JSON.stringify('2026-12-26T03:05:00.000Z'));
  });
});

describe('mergeScheduleUpdate (#570)', () => {
  it('keeps the stored values for omitted fields', () => {
    expect(mergeScheduleUpdate(STORED, { keep: 5 })).toEqual({ ...STORED, keep: 5 });
    expect(mergeScheduleUpdate(STORED, {})).toEqual(STORED);
    expect(mergeScheduleUpdate(STORED, { enabled: false, time: '23:59' })).toEqual({
      ...STORED,
      enabled: false,
      time: '23:59',
    });
  });

  it('re-validates the merge, so a corrupt stored row cannot ride through', () => {
    // The route validates the request and the store validates on read, but
    // the merge is the last gate before the row is written: an invalid
    // current value throws instead of being stored back.
    const corrupt = { ...STORED, time: '99:99' } as BackupSchedule;
    expect(() => mergeScheduleUpdate(corrupt, {})).toThrow();
  });
});