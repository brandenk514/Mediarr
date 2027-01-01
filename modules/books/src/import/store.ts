import { and, eq, ne, or, sql } from 'drizzle-orm';
import { holdsUnsafeCharacter, schema, type MediarrDb } from '@mediarr/db';
import { matchPlacedName, type BookFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the books import and identification need, so
 * attribution logic is testable without a live Postgres.
 */

export interface BookAuthorRow {
  id: string;
  name: string;
}

export interface BookRow {
  id: string;
  authorId: string;
  title: string;
  /** Tracked year — the engine uses it to break title ties. */
  year: number | null;
}

/** A book reference an ISBN resolves to (the edition's parent chain). */
export interface BookRefByIsbn {
  bookId: string;
  authorId: string;
}

/**
 * The edition row of an imported download (#639): what the link step
 * writes when a placed file resolves to a tracked book. One file owns one
 * row — the engine's rule — but keyed by the file, since editions carry
 * no unique tuple. The ISBNs and the edition key stay for the provider
 * paths to fill.
 */
export interface BookEditionFileLinkWrite {
  bookId: string;
  /** The library_files row of the placed file. */
  libraryFileId: string;
  /** The placed path inside the root folder. */
  filePath: string;
  /** Extension-derived format token; null when the extension doesn't parse. */
  format: string | null;
  /** Graded from the release name (#639); null when unparseable. */
  quality: BookFileQuality | null;
  addedAt: Date;
  /**
   * The ISBNs the file's own facts carry (#643): an EPUB package document
   * or a sidecar's. Null when the file carries none — the row keeps
   * whatever it tracks (fill-never-wipe, the upsert's rule).
   */
  isbn10?: string | null;
  isbn13?: string | null;
  /**
   * The OpenLibrary edition key the match proved (#643): it rides only
   * when no other row holds it — reprints repeat keys (#596), and the
   * unique index would crash the run instead of skipping the key.
   */
  editionKey?: string | null;
}

/**
 * Whether an edition key can be written (#643): null writes nothing, and
 * a key another row holds is left there — reprints repeat keys (#596),
 * and the unique index on edition_key would crash the run instead of
 * skipping the key. Resolves false when the key must stay out of the write.
 */
export async function editionKeyIsFree(
  db: MediarrDb,
  editionKey: string | null,
  excludeEditionId: string | null,
): Promise<boolean> {
  if (editionKey === null) {
    return false;
  }
  const [conflict] = await db
    .select({ id: schema.bookEditions.id })
    .from(schema.bookEditions)
    .where(
      excludeEditionId === null
        ? eq(schema.bookEditions.editionKey, editionKey)
        : and(
            eq(schema.bookEditions.editionKey, editionKey),
            ne(schema.bookEditions.id, excludeEditionId),
          ),
    )
    .limit(1);
  return conflict === undefined;
}

export interface BooksImportStore {
  /**
   * The author with this exact name, or else the only one whose name reads
   * like this in a path (see toPlacedName).
   */
  findAuthorByName(name: string): Promise<BookAuthorRow | null>;
  createAuthor(row: { name: string }): Promise<BookAuthorRow>;
  /** Distinct books tracked under an ISBN (either column), with their
   *  author — the engine attributes only when exactly one book carries it;
   *  dirty data repeats ISBNs, so ties fall through to filename attribution. */
  findBookRefsByIsbn(isbn13: string | null, isbn10: string | null): Promise<BookRefByIsbn[]>;
  /** All title matches under one author, exact ones or else those that read
   *  like this in a path — the engine breaks ties by year, never guesses. */
  findBooksByTitle(authorId: string, title: string): Promise<BookRow[]>;
  createBook(row: { authorId: string; title: string; year: number | null }): Promise<BookRow>;
  /**
   * Inserts the edition row a placed file owns (#639): one file owns one
   * row, the engine's rule — but keyed by the file, since editions carry
   * no unique tuple. A file that is already linked is a no-op, so a re-run
   * changes nothing — unless the re-download changed the row's path or
   * grade (#639 review): the same path lands on the same library_files
   * row, and the file link alone cannot tell the two imports apart.
   * Resolves true when THIS call wrote the row.
   */
  linkEditionFile(write: BookEditionFileLinkWrite): Promise<boolean>;
}

export function createBooksImportStore(db: MediarrDb): BooksImportStore {
  return {

    async findAuthorByName(name) {
      const [row] = await db
        .select({ id: schema.bookAuthors.id, name: schema.bookAuthors.name })
        .from(schema.bookAuthors)
        .where(eq(schema.bookAuthors.name, name))
        .limit(1);
      if (row !== undefined) {
        return row;
      }
      const placed = matchPlacedName(
        await db
          .select({ id: schema.bookAuthors.id, name: schema.bookAuthors.name })
          .from(schema.bookAuthors)
          .where(holdsUnsafeCharacter(schema.bookAuthors.name)),
        name,
        (author) => author.name,
      );
      return placed.length === 1 ? (placed[0] ?? null) : null;
    },

    async createAuthor(row) {
      const [created] = await db
        .insert(schema.bookAuthors)
        .values({ name: row.name })
        .returning({ id: schema.bookAuthors.id, name: schema.bookAuthors.name });
      if (!created) {
        throw new Error('Book author insert returned no row');
      }
      return created;
    },

    async findBookRefsByIsbn(isbn13, isbn10) {
      const conditions = [];
      if (isbn13 !== null) {
        conditions.push(eq(schema.bookEditions.isbn13, isbn13));
      }
      if (isbn10 !== null) {
        conditions.push(eq(schema.bookEditions.isbn10, isbn10));
      }
      if (conditions.length === 0) {
        return [];
      }
      const rows = await db
        .selectDistinct({
          bookId: schema.bookEditions.bookId,
          authorId: schema.bookBooks.authorId,
        })
        .from(schema.bookEditions)
        .innerJoin(
          schema.bookBooks,
          eq(schema.bookEditions.bookId, schema.bookBooks.id),
        )
        .where(conditions.length === 1 ? conditions[0] : or(...conditions));
      return rows;
    },

    async findBooksByTitle(authorId, title) {
      const books = await db
        .select({
          id: schema.bookBooks.id,
          authorId: schema.bookBooks.authorId,
          title: schema.bookBooks.title,
          year: schema.bookBooks.year,
        })
        .from(schema.bookBooks)
        .where(eq(schema.bookBooks.authorId, authorId));
      return matchPlacedName(books, title, (book) => book.title);
    },

    async createBook(row) {
      const [created] = await db
        .insert(schema.bookBooks)
        .values({
          authorId: row.authorId,
          title: row.title,
          year: row.year,
        })
        .returning({
          id: schema.bookBooks.id,
          authorId: schema.bookBooks.authorId,
          title: schema.bookBooks.title,
          year: schema.bookBooks.year,
        });
      if (!created) {
        throw new Error('Book insert returned no row');
      }
      return created;
    },

    async linkEditionFile(write) {
      // The file link is the key (#639): a row that holds this file already
      // is the link, and a re-run must not duplicate the edition — unless
      // the re-download changed its path or grade (#639 review): the same
      // path lands on the same library_files row, and the file link alone
      // cannot tell the two imports apart.
      const [existing] = await db
        .select({ id: schema.bookEditions.id })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.libraryFileId, write.libraryFileId))
        .limit(1);
      if (existing !== undefined) {
        // The graded JSON text as the comparison parameter; an ungraded
        // write rides as SQL NULL, so an ungraded row stays a no-op. The
        // add date is not in the set — it stays the first link's (#639).
        const qualityParam = write.quality === null ? null : JSON.stringify(write.quality);
        // #643: the provider facts an identified file carries fill what the
        // row lacks — set-when-null, the upsert's serverFacts rule; a value
        // already tracked stays. The edition key rides only when no other
        // row holds it (#596), so the guarded write is left out rather
        // than crashing the run on the unique index.
        const keyFree = await editionKeyIsFree(db, write.editionKey ?? null, existing.id);
        const refreshed = await db
          .update(schema.bookEditions)
          .set({
            filePath: write.filePath,
            format: write.format,
            quality: write.quality,
            isbn10: sql`coalesce(${schema.bookEditions.isbn10}, ${write.isbn10 ?? null})`,
            isbn13: sql`coalesce(${schema.bookEditions.isbn13}, ${write.isbn13 ?? null})`,
            ...(keyFree
              ? {
                  editionKey: sql`coalesce(${schema.bookEditions.editionKey}, ${write.editionKey ?? null})`,
                }
              : {}),
          })
          .where(
            and(
              eq(schema.bookEditions.id, existing.id),
              or(
                sql`${schema.bookEditions.filePath} is distinct from ${write.filePath}`,
                sql`${schema.bookEditions.quality} is distinct from ${qualityParam}`,
                sql`${schema.bookEditions.isbn10} is null and ${write.isbn10 ?? null} is not null`,
                sql`${schema.bookEditions.isbn13} is null and ${write.isbn13 ?? null} is not null`,
                ...(keyFree && write.editionKey !== undefined
                  ? [
                      sql`${schema.bookEditions.editionKey} is null and ${write.editionKey ?? null} is not null`,
                    ]
                  : []),
              ),
            ),
          )
          .returning({ id: schema.bookEditions.id });
        return refreshed.length > 0;
      }
      // #643: the insert carries the file's own ISBNs; the edition key
      // rides only when no other row holds it (#596).
      const keyFree = await editionKeyIsFree(db, write.editionKey ?? null, null);
      await db.insert(schema.bookEditions).values({
        bookId: write.bookId,
        libraryFileId: write.libraryFileId,
        filePath: write.filePath,
        format: write.format,
        quality: write.quality,
        addedAt: write.addedAt,
        isbn10: write.isbn10 ?? null,
        isbn13: write.isbn13 ?? null,
        editionKey: keyFree ? (write.editionKey ?? null) : null,
      });
      return true;
    },
  };
}
