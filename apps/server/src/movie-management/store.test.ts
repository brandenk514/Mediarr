import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMovieManagementStore } from './store.js';

/**
 * The re-match guard SQL (#358/#519) is checked here with a recording
 * driver — the same seam every other store uses: no live Postgres, just
 * the generated SQL and its parameters. The proxy driver has no
 * transactions; the callback runs on the recorder (the seam the grabs
 * store test established).
 */
function recordingDb(answer: (sql: string) => unknown[][] = () => []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: answer(sql) };
    },
    { schema },
  );
  const withTransaction = Object.assign(db, {
    transaction: (run: (tx: unknown) => Promise<unknown>) => run(db),
  });
  return { db: withTransaction as unknown as MediarrDb, queries };
}

/** Query 0 is the conflict pre-check select; query 1 the guarded update. */
const UPDATE_INDEX = 1;

describe('movie management store — re-match clearing (#358/#519)', () => {
  it('a re-match nulls the old match year, collection and release dates', async () => {
    const { db, queries } = recordingDb((sql) => (sql.startsWith('update') ? [['movie-1']] : []));
    const outcome = await createMovieManagementStore(db).setTmdbId('movie-1', 603, 111);

    expect(outcome).toEqual({ status: 'set' });
    const update = queries[UPDATE_INDEX];
    expect(update?.sql).toContain('"tmdb_id" = ');
    expect(update?.sql).toContain('"year" = ');
    expect(update?.sql).toContain('"collection_id" = ');
    expect(update?.sql).toContain('"theatrical_release_date" = ');
    expect(update?.sql).toContain('"digital_release_date" = ');
    expect(update?.sql).toContain('"physical_release_date" = ');
    // The new id plus the five nulled columns, then the row guard.
    expect(update?.params).toEqual([603, null, null, null, null, null, 'movie-1', 111]);
  });

  it('a first-time adoption keeps the file-owned year and writes only the id', async () => {
    const { db, queries } = recordingDb((sql) => (sql.startsWith('update') ? [['movie-1']] : []));
    const outcome = await createMovieManagementStore(db).setTmdbId('movie-1', 603, null);

    expect(outcome).toEqual({ status: 'set' });
    const update = queries[UPDATE_INDEX];
    expect(update?.sql).toContain('"tmdb_id" is null');
    expect(update?.sql).not.toContain('"year" = ');
    expect(update?.sql).not.toContain('release_date');
    expect(update?.params).toEqual([603, 'movie-1']);
  });

  it('answers conflict without writing when another movie holds the id', async () => {
    const { db, queries } = recordingDb((sql) => (sql.startsWith('select') ? [['other']] : []));
    const outcome = await createMovieManagementStore(db).setTmdbId('movie-1', 603, 111);

    expect(outcome).toEqual({ status: 'conflict' });
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toMatch(/^select/);
  });

  it('answers stale when the guard no longer matches', async () => {
    const { db } = recordingDb(() => []);
    const outcome = await createMovieManagementStore(db).setTmdbId('movie-1', 603, 111);

    expect(outcome).toEqual({ status: 'stale' });
  });
});