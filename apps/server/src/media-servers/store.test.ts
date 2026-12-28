import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMediaServerStore } from './store.js';

/** A driver that records each query and answers with no rows. */
function recordingDb() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

describe('createMediaServerStore — remove (#277)', () => {
  it('clears only the add dates: linked module rows stay owned', async () => {
    const { db, queries } = recordingDb();
    const removed = await createMediaServerStore(db).remove('srv-1');

    // No file-state clear: disconnecting a server does not remove any file,
    // and clearing would make the wanted sweeps re-download owned media.
    // Their add date is this server's, so it goes (#638) — before the delete,
    // whose cascade nulls the links that find the rows.
    expect(queries).toHaveLength(5);
    const clears = queries.slice(0, 4);
    expect(clears.map(({ sql }) => /update "([a-z_]+)"/.exec(sql)?.[1])).toEqual([
      'movies',
      'tv_episodes',
      'book_editions',
      'music_albums',
    ]);
    for (const clear of clears) {
      expect(clear.sql).toContain('set "added_at" = $1 where');
      expect(clear.sql).toContain('"media_libraries"."media_server_id" = $2');
      expect(clear.params).toEqual([null, 'srv-1']);
    }
    expect(queries[4]?.sql).toContain('delete from "media_servers"');
    expect(queries[4]?.params).toEqual(['srv-1']);
    expect(removed).toBe(false); // the driver answered the delete with no rows
  });
});

describe('media-server store — setHealth', () => {
  it('matches the probed configuration', async () => {
    const { db, queries } = recordingDb();
    await createMediaServerStore(db).setHealth('s1', null, {
      type: 'plex',
      url: 'http://host:32400',
      credential: 'ciphertext',
    });
    expect(queries[0]?.sql).toMatch(
      /where \(.*"id" = \$2 and .*"type" = \$3 and .*"url" = \$4 and .*"credential" = \$5\)$/,
    );
    expect(queries[0]?.params.slice(1)).toEqual(['s1', 'plex', 'http://host:32400', 'ciphertext']);
  });

  it('is unconditional without a probed configuration', async () => {
    const { db, queries } = recordingDb();
    await createMediaServerStore(db).setHealth('s1', null);
    expect(queries[0]?.sql).toMatch(/where "media_servers"."id" = \$2$/);
  });
});
