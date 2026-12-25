import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { createNamingFormatStore, type NamingFormatStore } from '../naming/store.js';

/** The book-naming format's key in the generic `settings` table (#45). */
export const BOOK_NAMING_FORMAT_KEY = 'books.naming-format';

/** One tracked edition, in the shape the preview renderer needs (#45). */
export interface BookNamingPreviewRow {
  editionId: string;
  authorName: string;
  bookTitle: string;
  year: number | null;
  /** The author's folder on disk; null until a root folder assigns one. */
  authorPath: string | null;
}

export interface BookNamingStore extends NamingFormatStore {
  getEditionPreviewRow(editionId: string): Promise<BookNamingPreviewRow | null>;
}

export function createBookNamingStore(db: MediarrDb): BookNamingStore {
  return {
    ...createNamingFormatStore(db, BOOK_NAMING_FORMAT_KEY, 'book'),

    async getEditionPreviewRow(editionId) {
      const [row] = await db
        .select({
          editionId: schema.bookEditions.id,
          authorName: schema.bookAuthors.name,
          bookTitle: schema.bookBooks.title,
          year: schema.bookBooks.year,
          authorPath: schema.bookAuthors.path,
        })
        .from(schema.bookEditions)
        .innerJoin(schema.bookBooks, eq(schema.bookEditions.bookId, schema.bookBooks.id))
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
        .where(eq(schema.bookEditions.id, editionId))
        .limit(1);
      return row ?? null;
    },
  };
}
