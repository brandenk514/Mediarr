import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createMovieImportStore } from './store.js';

/** A driver that records each query and answers them with `answers` in turn. */
function fakeDb(answers: unknown[][][] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(
    async (sql, params) => {
      queries.push({ sql, params });
      return { rows: answers[queries.length - 1] ?? [] };
    },
    { schema },
  );
  return { db: db as unknown as MediarrDb, queries };
}

const ADDED = new Date('2026-12-20T10:00:00.000Z');

describe('movies import store — the movie file-slot guard (#639)', () => {
  it('moves a linked row’s media-server link and nothing else', async () => {
    const { db, queries } = fakeDb();
    await createMovieImportStore(db).updateMovieFile({
      movieId: 'movie-1',
      mediaItemId: 'mi-1',
      addedAt: ADDED,
      filePath: '/library/The Matrix (1999)/The Matrix (1999).mkv',
      quality: null,
    });

    // Two mutually exclusive statements: the guard decides which one the
    // row sees — never both, never a third write over the file slot.
    expect(queries).toHaveLength(2);
    const [linked, unlinked] = queries;
    expect(linked?.sql).toMatch(/^update "movies" set "media_item_id" = \$1/);
    expect(linked?.sql).toContain('"id" = $2');
    expect(linked?.sql).toContain('"library_file_id" is not null');
    expect(linked?.sql).not.toContain('"file_path"');
    expect(linked?.sql).not.toContain('"quality"');
    expect(linked?.sql).not.toContain('"added_at"');
    expect(linked?.params).toEqual(['mi-1', 'movie-1']);

    // An unlinked row still refreshes the whole file slot, as before.
    expect(unlinked?.sql).toMatch(/^update "movies" set/);
    expect(unlinked?.sql).toContain('"added_at"');
    expect(unlinked?.sql).toContain('"file_path"');
    expect(unlinked?.sql).toContain('"quality"');
    expect(unlinked?.sql).toContain('"library_file_id" is null');
    expect(unlinked?.params).toEqual([
      'mi-1',
      ADDED.toISOString(),
      '/library/The Matrix (1999)/The Matrix (1999).mkv',
      null,
      'movie-1',
    ]);
  });
});