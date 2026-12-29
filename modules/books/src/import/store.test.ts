import { schema, type MediarrDb } from '@mediarr/db';
import { drizzle } from 'drizzle-orm/pg-proxy';
import { describe, expect, it } from 'vitest';
import { createBooksImportStore, type BookEditionWrite } from './store.js';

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

const EDITION_WRITE: BookEditionWrite = {
  bookId: 'book-1',
  mediaItemId: 'mi-1',
  addedAt: ADDED,
  filePath: '/library/books/Some Author/A Book/Some Author - A Title.epub',
  format: 'epub',
  quality: null,
  isbn10: null,
  isbn13: null,
};

describe('books import store — the edition file-link rules (#639)', () => {
  it('moves a linked row’s media-server link and nothing else', async () => {
    // pg-proxy maps driver rows positionally, in the select's field order.
    const { db, queries } = fakeDb([[['edition-1', 'lf-1']]]);
    await createBooksImportStore(db).upsertEdition(EDITION_WRITE);

    expect(queries).toHaveLength(2);
    const [select, update] = queries;
    expect(select?.sql).toContain('from "book_editions"');
    expect(select?.sql).toContain('"media_item_id" = $1');
    // The file's path, grade and date belong to the library file — the
    // sync's placed name (which carries no quality tokens) never writes
    // over them; only the book re-link and the fill-never-wipe facts do.
    expect(update?.sql).toMatch(/^update "book_editions" set/);
    expect(update?.sql).toContain('"book_id"');
    expect(update?.sql).toContain('"media_item_id"');
    expect(update?.sql).toContain('"format"');
    expect(update?.sql).not.toContain('"file_path"');
    expect(update?.sql).not.toContain('"quality"');
    expect(update?.sql).not.toContain('"added_at"');
    expect(update?.params).toEqual(['book-1', 'epub', 'mi-1', 'edition-1']);
  });

  it('fills server facts without wiping: a null format writes no format', async () => {
    const { db, queries } = fakeDb([[['edition-1', 'lf-1']]]);
    await createBooksImportStore(db).upsertEdition({ ...EDITION_WRITE, format: null });

    const update = queries[1];
    expect(update?.sql).not.toContain('"format"');
    expect(update?.params).toEqual(['book-1', 'mi-1', 'edition-1']);
  });

  it('takes over an import-linked edition that already carries the file', async () => {
    const { db, queries } = fakeDb([[], [['edition-1']]]);
    await createBooksImportStore(db).upsertEdition(EDITION_WRITE);

    expect(queries).toHaveLength(3);
    const [, fileOwner, update] = queries;
    // The takeover only reaches rows the import linked: a plain shell is
    // the #293 replacement mechanism's own input, not this query's.
    expect(fileOwner?.sql).toContain('"file_path" = $1');
    expect(fileOwner?.sql).toContain('"media_item_id" is null');
    expect(fileOwner?.sql).toContain('"library_file_id" is not null');
    // The takeover moves the link; the file's path, grade and date stay.
    expect(update?.sql).toMatch(/^update "book_editions" set/);
    expect(update?.sql).toContain('"book_id"');
    expect(update?.sql).toContain('"media_item_id"');
    expect(update?.sql).not.toContain('"file_path"');
    expect(update?.sql).not.toContain('"quality"');
    expect(update?.sql).not.toContain('"added_at"');
    expect(update?.params).toEqual(['book-1', 'epub', 'mi-1', 'edition-1']);
  });

  it('inserts when neither the item nor an import-linked row carries the file', async () => {
    const { db, queries } = fakeDb([[], []]);
    await createBooksImportStore(db).upsertEdition(EDITION_WRITE);

    expect(queries).toHaveLength(3);
    expect(queries[2]?.sql).toMatch(/^insert into "book_editions"/);
    expect(queries[2]?.sql).toContain('"library_file_id"');
  });

  it('never counts a linked row as a superseded shell', async () => {
    const { db, queries } = fakeDb([[['book-1', 'book-2']]]);
    const removed = await createBooksImportStore(db).deleteSupersededEditionShells();

    expect(removed).toEqual([{ bookId: 'book-1', replacedInBookId: 'book-2' }]);
    expect(queries).toHaveLength(1);
    const shell = queries[0];
    expect(shell?.sql).toMatch(/^delete from "book_editions"/);
    expect(shell?.sql).toContain('"media_item_id" is null');
    expect(shell?.sql).toContain('"edition_key" is null');
    // A row an import linked owns a recorded file, and deleting it would
    // undo the import — the shells pass never sees it.
    expect(shell?.sql).toContain('"library_file_id" is null');
    expect(shell?.sql).toContain('exists');
  });
});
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
