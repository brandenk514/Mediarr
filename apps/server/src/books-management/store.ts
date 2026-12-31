import { and, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { editionHasFile } from '@mediarr/module-books';
import {
  forgetIdentification,
  isDownloading,
  type RemovalOutcome,
  type Transaction,
} from '../management/remove.js';
import { writeMonitored } from '../management/store.js';

/**
 * Persistence surface the books-management service (issue #46) needs, so
 * the mutation logic is testable without a live Postgres — same pattern as
 * MusicAdminStore in music-management/store.ts. Readarr monitors at both
 * levels, so the store writes both tables; no provider-id writes exist
 * for books (OpenLibrary matching happens during import, #175).
 */
export interface BookAdminStore {
  /** Writes the author's monitored flag; false when no such author exists. */
  setAuthorMonitored(id: string, monitored: boolean): Promise<boolean>;
  /** Writes the book's monitored flag; false when no such book exists. */
  setBookMonitored(id: string, monitored: boolean): Promise<boolean>;
  /** The book's id when it exists — the grab mount's scope check (#176). */
  getBook(id: string): Promise<{ id: string } | null>;
}

/** Removes a book that has no files, as `removeMovie` does. The author stays. */
export async function removeBook(tx: Transaction, id: string): Promise<RemovalOutcome> {
  const { bookBooks, bookEditions } = schema;
  // The locks hold off a new grab, a new edition and a file being linked until
  // this is done. What is read below is read after them.
  const [book] = await tx
    .select({ id: bookBooks.id })
    .from(bookBooks)
    .where(eq(bookBooks.id, id))
    .for('update');
  if (book === undefined) return 'not_found';
  const editions = await tx
    .select({ libraryFileId: bookEditions.libraryFileId })
    .from(bookEditions)
    .where(eq(bookEditions.bookId, id))
    .orderBy(bookEditions.id)
    .for('update');
  const [withFile] = await tx
    .select({ id: bookEditions.id })
    .from(bookEditions)
    .where(and(eq(bookEditions.bookId, id), editionHasFile()))
    .limit(1);
  if (withFile !== undefined) return 'has_file';
  if (await isDownloading(tx, ['bookId', id])) return 'download_running';
  await forgetIdentification(
    tx,
    editions.map(({ libraryFileId }) => libraryFileId),
  );
  await tx.delete(bookBooks).where(eq(bookBooks.id, id));
  return 'removed';
}

export function createBooksManagementStore(db: MediarrDb): BookAdminStore {
  return {
    setAuthorMonitored: (id, monitored) => writeMonitored(db, schema.bookAuthors, id, monitored),

    setBookMonitored: (id, monitored) => writeMonitored(db, schema.bookBooks, id, monitored),

    async getBook(id) {
      const [row] = await db
        .select({ id: schema.bookBooks.id })
        .from(schema.bookBooks)
        .where(eq(schema.bookBooks.id, id))
        .limit(1);
      return row ?? null;
    },
  };
}
