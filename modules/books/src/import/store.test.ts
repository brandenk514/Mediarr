import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createBooksImportStore } from './store.js';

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

describe('books import store — the link write’s path-or-grade guard (#639 review)', () => {
  const QUALITY_EPUB = { format: 'epub', gradedFrom: 'filename' } as const;
  const LINK_WRITE = {
    bookId: 'book-1',
    libraryFileId: 'lf-1',
    filePath: '/library/books/Some Author/A Book/Some Author - A Title.epub',
    format: 'epub',
    quality: QUALITY_EPUB,
    addedAt: ADDED,
  };

  it('refreshes the file slot while the row’s path or grade differs', async () => {
    // The select finds the row that already carries the file, and the
    // update answers with the row it wrote.
    const { db, queries } = fakeDb([[['edition-1']], [['edition-1']]]);
    const written = await createBooksImportStore(db).linkEditionFile(LINK_WRITE);

    expect(written).toBe(true);
    expect(queries).toHaveLength(2);
    const [, update] = queries;
    expect(update?.sql).toMatch(/^update "book_editions" set/);
    // A re-download of the same path lands on the same library_files row
    // (#639 review): the guard compares the path and the grade, so the
    // re-imported file's grade replaces the old one — the file link alone
    // cannot tell the two imports apart.
    expect(update?.sql).toContain('"file_path" is distinct from');
    expect(update?.sql).toContain('"quality" is distinct from');
    // The add date is not in the set — it stays the first link's (#639).
    expect(update?.sql).not.toContain('"added_at"');
    expect(update?.params).toContain(JSON.stringify(QUALITY_EPUB));
  });

  it('leaves the row alone when path and grade are the same', async () => {
    // The update's WHERE finds nothing to change: the fake answers the
    // returning with no rows, and the call reports no write (#639).
    const { db, queries } = fakeDb([[['edition-1']], []]);
    const written = await createBooksImportStore(db).linkEditionFile(LINK_WRITE);

    expect(written).toBe(false);
    expect(queries).toHaveLength(2);
  });
});
