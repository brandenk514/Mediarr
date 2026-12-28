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

describe('movies import store — the link write’s path-or-grade guard (#639 review)', () => {
  const QUALITY_1080P = { resolution: '1080p', source: 'web', gradedFrom: 'filename' } as const;

  it('compares the file link, the path and the grade — not the link alone', async () => {
    const { db, queries } = fakeDb([[['movie-1']]]);
    const written = await createMovieImportStore(db).linkImportedFile({
      movieId: 'movie-1',
      libraryFileId: 'lf-1',
      filePath: '/library/The Matrix (1999)/The Matrix (1999) [1080p][web].mkv',
      quality: QUALITY_1080P,
      addedAt: ADDED,
    });

    expect(written).toBe(true);
    expect(queries).toHaveLength(1);
    const sql = queries[0]?.sql ?? '';
    // A re-download of the same path lands on the same library_files row
    // (#639 review): the guard must not skip the write on the file link
    // alone — the path and the grade carry their own comparisons, so the
    // re-imported file's grade replaces the old one.
    expect(sql).toContain('"library_file_id" is distinct from');
    expect(sql).toContain('"file_path" is distinct from');
    expect(sql).toContain('"quality" is distinct from');
    // The grade rides as its graded JSON text; the add date keeps its
    // first-link coalesce (#639).
    expect(queries[0]?.params).toContain(JSON.stringify(QUALITY_1080P));
    expect(sql).toContain('coalesce("movies"."added_at"');
  });

  it('rides an ungraded write as SQL NULL, keeping a re-run a no-op', async () => {
    const { db, queries } = fakeDb([[]]);
    await createMovieImportStore(db).linkImportedFile({
      movieId: 'movie-1',
      libraryFileId: 'lf-1',
      filePath: '/library/The Matrix (1999)/The Matrix (1999).mkv',
      quality: null,
      addedAt: ADDED,
    });

    // The quality comparison parameter — the last one, after the SET —
    // is a null parameter, SQL NULL: a re-run of an ungraded file finds
    // nothing distinct (#639 review); a JSON 'null' text would compare
    // distinct from SQL NULL and rewrite every re-run.
    expect(queries[0]?.params.at(-1)).toBeNull();
  });
});
