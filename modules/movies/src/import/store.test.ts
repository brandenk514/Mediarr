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

describe('movies import store — the file lookup and the gone-file rules (#687 review)', () => {
  it('matches the file by its row or its ABSOLUTE path, never a relative one', async () => {
    const { db, queries } = fakeDb([[['movie-1', null, 1999, null, 'lf-1', null]]]);
    const row = await createMovieImportStore(db).findMovieForFile({
      libraryFileId: 'lf-1',
      absolutePath: '/media/movies/Dune.2021.1080p.BluRay.x264.mkv',
    });

    expect(row).toMatchObject({ id: 'movie-1', libraryFileId: 'lf-1' });
    expect(queries).toHaveLength(1);
    const sql = queries[0]?.sql ?? '';
    // The same relative path in two root folders is two files: the lookup
    // compares the ABSOLUTE path, which carries the root folder in itself
    // — and never a list of candidate paths.
    expect(sql).toContain('"library_file_id" = $1');
    expect(sql).toContain('"file_path" = $2');
    expect(sql).not.toContain(' in (');
    expect(queries[0]?.params).toEqual(['lf-1', '/media/movies/Dune.2021.1080p.BluRay.x264.mkv', 1]);
  });

  it('folds the tracked titles in JS and matches the fold itself', async () => {
    const { db, queries } = fakeDb([
      [
        ['movie-1', null, 2001, null, null, null, 'Amélie'],
        ['movie-2', null, 1999, null, null, null, 'The Matrix'],
      ],
    ]);
    const rows = await createMovieImportStore(db).findMoviesByFoldedTitle('amelie');

    // No SQL spelling of the accent fold exists without a database
    // extension: the rows are folded here, with the same pure function
    // every caller uses, and matched by the fold itself (#687 review).
    expect(rows.map((row) => row.id)).toEqual(['movie-1']);
    expect(rows[0]?.title).toBe('Amélie');
    expect(queries).toHaveLength(1);
  });

  it('answers an empty fold without touching the database', async () => {
    const { db, queries } = fakeDb();
    expect(await createMovieImportStore(db).findMoviesByFoldedTitle('')).toEqual([]);
    expect(queries).toHaveLength(0);
  });

  it('asks whether the file the movie points at is gone', async () => {
    const gone = fakeDb([[['lf-gone']]]);
    expect(await createMovieImportStore(gone.db).movieFileGone('lf-gone')).toBe(true);
    const sql = gone.queries[0]?.sql ?? '';
    // The gone mark the scanner writes (#637): the row still carries its
    // path, but the file is not on the disk.
    expect(sql).toContain('"library_files"');
    expect(sql).toContain('"gone_at" is not null');
    expect(gone.queries[0]?.params).toEqual(['lf-gone', 1]);

    const present = fakeDb([[]]);
    expect(await createMovieImportStore(present.db).movieFileGone('lf-1')).toBe(false);
  });

  it('picks the version to promote from the versions whose file is there', async () => {
    const { db, queries } = fakeDb([[]]);
    expect(await createMovieImportStore(db).findVersionToPromote('movie-1')).toBeNull();

    // The join and the gone guard are the promotion's contract: a version
    // whose file is gone too cannot take the slot over — it would recreate
    // the very state the promotion fixes (#687 review).
    const sql = queries[0]?.sql ?? '';
    expect(sql).toContain('"movie_versions"');
    expect(sql).toContain('inner join "library_files"');
    expect(sql).toContain('"gone_at" is null');
    expect(queries[0]?.params).toEqual(['movie-1']);
  });

  it('drops a version row after its file has taken the slot over', async () => {
    const { db, queries } = fakeDb([[]]);
    await createMovieImportStore(db).removeMovieVersion('movie-1', 'lf-version');

    expect(queries).toHaveLength(1);
    const sql = queries[0]?.sql ?? '';
    expect(sql).toMatch(/^delete from "movie_versions"/);
    expect(sql).toContain('"movie_id" = $1');
    expect(sql).toContain('"library_file_id" = $2');
    expect(queries[0]?.params).toEqual(['movie-1', 'lf-version']);
  });
});
