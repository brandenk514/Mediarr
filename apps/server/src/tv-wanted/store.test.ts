import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createTvWantedStore } from './store.js';

/**
 * The sweep tests run against a fake store, so what missingEpisodeIds asks
 * the database is checked here with a driver that records each query.
 */
function recordingDb(rows: unknown[][] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

describe('tv wanted store — missingEpisodeIds', () => {
  it('asks for the file-less episodes of one season', async () => {
    const { db, queries } = recordingDb([['ep-1'], ['ep-2']]);
    const ids = await createTvWantedStore(db).missingEpisodeIds('series-1', 3, [1, 2]);
    expect(ids).toEqual(['ep-1', 'ep-2']);
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).toContain(
      'not ("tv_episodes"."file_path" is not null and not (exists (select 1 from ' +
        'library_files lf where lf.id = "tv_episodes"."library_file_id" and lf.gone_at is ' +
        'not null)))',
    );
    // Episode numbers are stored as text.
    expect(queries[0]?.params).toEqual(['series-1', 3, '1', '2']);
  });

  it('skips the query when no episode is asked for', async () => {
    const { db, queries } = recordingDb();
    expect(await createTvWantedStore(db).missingEpisodeIds('series-1', 3, [])).toEqual([]);
    expect(queries).toHaveLength(0);
  });
});

describe('tv wanted store — episodeId', () => {
  it('looks in one season of the series', async () => {
    const { db, queries } = recordingDb([['ep-1']]);
    expect(await createTvWantedStore(db).episodeId('series-1', 3, 2)).toBe('ep-1');
    expect(queries[0]?.params).toEqual(['series-1', 3, '2', 1]);
    expect(await createTvWantedStore(recordingDb().db).episodeId('series-1', 3, 2)).toBeNull();
  });
});
