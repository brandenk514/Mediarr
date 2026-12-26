import { type MediarrDb, schema } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { BACKUP_LAST_RESULT_KEY, createBackupStatusStore } from './status.js';

/**
 * The SQL behind the last-result record. The job and route tests run against
 * a fake store, so the storage layer is checked here: a driver that records
 * each query and answers with the rows a test presets — positional, the way
 * a Postgres result set arrives.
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

const RESULT = { at: '2026-12-26T16:31:00.000Z', ok: true, code: null };

describe('backup status store (#568)', () => {
  it('reads the last result from the settings table by its key', async () => {
    const { db, queries } = recordingDb([[RESULT]]);
    const stored = await createBackupStatusStore(db).get();
    expect(stored).toEqual(RESULT);
    expect(queries[0]?.sql).toMatch(/select .* from "settings" where .*"key" = \$1/);
    expect(queries[0]?.params[0]).toBe(BACKUP_LAST_RESULT_KEY);
  });

  it('reports no result when none is stored', async () => {
    const { db } = recordingDb([]);
    await expect(createBackupStatusStore(db).get()).resolves.toBeNull();
  });

  it('reads a corrupted row as no result instead of failing the status', async () => {
    // The status endpoint serves #570/#571: a stale or hand-edited row must
    // not take it down — it reads as "no result yet" (#568).
    for (const value of [{ at: 'nope' }, { ok: 'yes' }, null, 42]) {
      const { db } = recordingDb([[value]]);
      await expect(createBackupStatusStore(db).get()).resolves.toBeNull();
    }
  });

  it('stores the result as an upsert on its settings key', async () => {
    const { db, queries } = recordingDb([]);
    await createBackupStatusStore(db).set(RESULT);
    const sql = queries[0]?.sql ?? '';
    expect(sql).toMatch(/insert into "settings"/);
    // A second backup must update the one row, not die on the primary key.
    expect(sql).toMatch(/on conflict \("key"\) do update set/);
    expect(queries[0]?.params[0]).toBe(BACKUP_LAST_RESULT_KEY);
    // The jsonb value rides as a parameter, and the update time is stamped
    // as a serialised timestamp — never a raw driver object.
    expect(queries[0]?.params).toContain(JSON.stringify(RESULT));
    expect(
      queries[0]?.params.some((param) => typeof param === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(param)),
    ).toBe(true);
  });
});