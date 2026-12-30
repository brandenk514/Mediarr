import { and, eq, exists, isNull, sql, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  DEFAULT_READING_PREFERENCES,
  READING_FORMAT,
  READING_PREFERENCES,
  type ReadingFormat,
  type ReadingPreferences,
} from '@mediarr/shared';
import { extensionOf } from '../download-import/layout.js';

const { bookAuthors, bookBooks, bookEditions, libraryFiles, rootFolders, userPreferences } = schema;

/** What a user chose for the text of books (#440), one row for each user. */
const PREFERENCES_KEY = 'reading.text';

export interface ReadingEdition {
  id: string;
  format: ReadingFormat;
}

export interface ReadingStore {
  /** Null when there is no such book. The editions are those that the reader can open. */
  book(id: string): Promise<{ title: string; author: string; editions: ReadingEdition[] } | null>;
  /** Null when there is no such edition, or none that the reader can open. */
  file(editionId: string): Promise<{ storedPath: string; format: ReadingFormat } | null>;
  preferences(userId: string): Promise<ReadingPreferences>;
  savePreferences(userId: string, preferences: ReadingPreferences): Promise<void>;
}

/**
 * The file of an edition can be opened: a scan found it and it is still there,
 * as for the players, and it is in a format of the reader.
 */
function canBeRead(): SQL {
  return and(
    isNull(libraryFiles.goneAt),
    sql`lower(${libraryFiles.path}) similar to ${`%.(${READING_FORMAT.options.join('|')})`}`,
  )!;
}

/** Whether the reader can open one of the editions of a row of `book_books`. */
export function bookCanBeRead(db: Pick<MediarrDb, 'select'>): SQL {
  return exists(
    db
      .select({ id: bookEditions.id })
      .from(bookEditions)
      .innerJoin(libraryFiles, eq(libraryFiles.id, bookEditions.libraryFileId))
      .where(and(eq(bookEditions.bookId, bookBooks.id), canBeRead())),
  );
}

const formatOf = (path: string): ReadingFormat => READING_FORMAT.parse(extensionOf(path));

export function createReadingStore(db: MediarrDb): ReadingStore {
  return {
    async book(id) {
      const [book] = await db
        .select({ title: bookBooks.title, author: bookAuthors.name })
        .from(bookBooks)
        .innerJoin(bookAuthors, eq(bookAuthors.id, bookBooks.authorId))
        .where(eq(bookBooks.id, id));
      if (book === undefined) return null;
      const rows = await db
        .select({ id: bookEditions.id, path: libraryFiles.path })
        .from(bookEditions)
        .innerJoin(libraryFiles, eq(libraryFiles.id, bookEditions.libraryFileId))
        .where(and(eq(bookEditions.bookId, id), canBeRead()))
        .orderBy(bookEditions.id);
      const editions = rows.map((row) => ({ id: row.id, format: formatOf(row.path) }));
      // An EPUB fits its text to the screen, so it comes first.
      const order = READING_FORMAT.options;
      editions.sort((a, b) => order.indexOf(a.format) - order.indexOf(b.format));
      return { ...book, editions };
    },

    async file(editionId) {
      const [row] = await db
        .select({ rootPath: rootFolders.path, path: libraryFiles.path })
        .from(bookEditions)
        .innerJoin(libraryFiles, eq(libraryFiles.id, bookEditions.libraryFileId))
        .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .where(and(eq(bookEditions.id, editionId), canBeRead()));
      if (row === undefined) return null;
      return { storedPath: `${row.rootPath}/${row.path}`, format: formatOf(row.path) };
    },

    async preferences(userId) {
      const [row] = await db
        .select({ value: userPreferences.value })
        .from(userPreferences)
        .where(and(eq(userPreferences.userId, userId), eq(userPreferences.key, PREFERENCES_KEY)));
      return READING_PREFERENCES.safeParse(row?.value).data ?? DEFAULT_READING_PREFERENCES;
    },

    async savePreferences(userId, value) {
      await db
        .insert(userPreferences)
        .values({ userId, key: PREFERENCES_KEY, value })
        .onConflictDoUpdate({
          target: [userPreferences.userId, userPreferences.key],
          set: { value, updatedAt: new Date() },
        });
    },
  };
}
