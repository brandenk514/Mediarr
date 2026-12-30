import { and, eq, exists, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { holdsUnsafeCharacter, moveTitleProgress, schema, type MediarrDb } from '@mediarr/db';
import { matchPlacedName, type BookFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the books import engine (issue #175) needs,
 * so attribution logic is testable without a live Postgres — same pattern
 * as MusicImportStore in the music module and MovieImportStore in movies.
 */

/** A synced book item (media_items joined to a 'books' media library). */
export interface BooksImportItemRow {
  id: string;
  title: string;
  /** Server-reported publication year; null when the server has none. */
  year: number | null;
  /** The item's add date (#638); null when the server reports none. */
  addedAt: Date | null;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
}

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

export interface BookEditionWrite {
  bookId: string;
  mediaItemId: string;
  /** The linked item's add date (#638); null when the server reports none. */
  addedAt: Date | null;
  filePath: string;
  /** Extension-derived format token; null when the extension doesn't parse. */
  format: string | null;
  /** Graded quality from the file extension (#45); null when unparseable. */
  quality: BookFileQuality | null;
  isbn10: string | null;
  isbn13: string | null;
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
  /** Every book item under libraries mapped to the 'books' module. */
  listBookItems(): Promise<BooksImportItemRow[]>;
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
   * Insert-or-refresh the edition linked to one media item; re-imports
   * update the same row instead of duplicating. An edition an import
   * linked to the same file is taken over instead of duplicated (#639),
   * and a linked edition keeps its file's path, grade and date — the sync
   * moves the media-item link only.
   */
  upsertEdition(write: BookEditionWrite): Promise<void>;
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
  /**
   * The edition currently linked to one media item, with its book (#293):
   * the engine reads this BEFORE upserting, so a re-link that moves an
   * edition from one book to another is visible — the old book may end up
   * empty and gets pruned after the run.
   */
  findEditionByMediaItem(mediaItemId: string): Promise<{ id: string; bookId: string } | null>;
  /** How many editions a book still carries (#293) — the prune gate. */
  countEditionsForBook(bookId: string): Promise<number>;
  /**
   * Deletes a book row (#293); its editions go with it via the FK cascade
   * — the engine only calls this for books the run just emptied. What users
   * read and marked (#607) goes to the book its files moved to.
   */
  deleteBook(id: string, movedToBookId: string): Promise<boolean>;
  /**
   * Deletes superseded edition shells (#293): rows with neither a
   * media-item link nor an OpenLibrary editionKey that a linked edition
   * replaces — one of the same book, or one at the same file path. Returns
   * the book of each deleted row with the book of the edition that replaces
   * it, one entry per row. A shell nothing replaces stays: its file path is
   * what keeps the wanted sweep from re-downloading the book after a server
   * is removed or a file renamed.
   * A row an import linked (#639) never counts as a shell: it owns a
   * recorded file, and deleting it would undo the import.
   */
  deleteSupersededEditionShells(): Promise<{ bookId: string; replacedInBookId: string }[]>;
}

export function createBooksImportStore(db: MediarrDb): BooksImportStore {
  return {
    async listBookItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          year: schema.mediaItems.year,
          addedAt: schema.mediaItems.addedAt,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'books'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'book'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        year: row.year,
        addedAt: row.addedAt,
        details: (row.details ?? null) as Record<string, unknown> | null,
      }));
    },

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

    async upsertEdition(write) {
      // No unique index on mediaItemId (the link is set-null by design), so
      // the upsert is find-then-write; the fixed dedupe jobId keeps one
      // import job running at a time, so the read-then-write is safe here.
      const [existing] = await db
        .select({
          id: schema.bookEditions.id,
          libraryFileId: schema.bookEditions.libraryFileId,
        })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.mediaItemId, write.mediaItemId))
        .limit(1);
      // Server facts refresh when present; holes fill, never wipe — a
      // re-sync without providerIds keeps the tracked ISBN/format.
      const serverFacts = {
        ...(write.format !== null ? { format: write.format } : {}),
        ...(write.isbn10 !== null ? { isbn10: write.isbn10 } : {}),
        ...(write.isbn13 !== null ? { isbn13: write.isbn13 } : {}),
      };
      if (existing !== undefined) {
        if (existing.libraryFileId !== null) {
          // A row an import linked (#639): the sync owns the media-server
          // link only — the file's path, grade and date belong to the
          // library file, and the next sync must not write the server's
          // placed name (which carries no quality tokens) over them. The
          // book re-link still happens: an ISBN correction re-points it.
          await db
            .update(schema.bookEditions)
            .set({ bookId: write.bookId, mediaItemId: write.mediaItemId, ...serverFacts })
            .where(eq(schema.bookEditions.id, existing.id));
          return;
        }
        await db
          .update(schema.bookEditions)
          .set({
            // The link and path are the item's current facts — they always
            // refresh (an ISBN correction re-links the edition to its book);
            // the add date rides the link (#638).
            bookId: write.bookId,
            addedAt: write.addedAt,
            filePath: write.filePath,
            // The grade follows the file's current extension (#45) — like
            // the music upsert (#41) it always refreshes: an unparseable
            // extension re-imports as ungraded rather than keeping a stale
            // grade. The grade is derived from the path, so it mirrors the
            // path exactly; the server facts below keep fill-never-wipe.
            quality: write.quality,
            ...serverFacts,
          })
          .where(eq(schema.bookEditions.id, existing.id));
        return;
      }
      // No edition carries this item — but one may already carry the FILE
      // (#639 review): an import placed and linked the edition before the
      // server saw it, and the sync has not linked the item yet. Take that
      // row over instead of inserting a second edition for the same file —
      // the extra row is what the shells pass deletes, link and all. Only
      // an import-linked row is taken over: a plain shell (no file link) is
      // the #293 replacement mechanism's own input — inserting beside it
      // and letting the shells pass delete it is how a re-added item's old
      // book gets pruned.
      const [fileOwner] = await db
        .select({ id: schema.bookEditions.id })
        .from(schema.bookEditions)
        .where(
          and(
            eq(schema.bookEditions.filePath, write.filePath),
            isNull(schema.bookEditions.mediaItemId),
            isNotNull(schema.bookEditions.libraryFileId),
          ),
        )
        .limit(1);
      if (fileOwner !== undefined) {
        // The row carries the import's file link: take it over, keeping
        // its path, grade and date — like any linked row above, the sync
        // moves the media-item link (and the book re-link) only.
        await db
          .update(schema.bookEditions)
          .set({ bookId: write.bookId, mediaItemId: write.mediaItemId, ...serverFacts })
          .where(eq(schema.bookEditions.id, fileOwner.id));
        return;
      }
      await db.insert(schema.bookEditions).values({
        bookId: write.bookId,
        mediaItemId: write.mediaItemId,
        addedAt: write.addedAt,
        filePath: write.filePath,
        format: write.format,
        isbn10: write.isbn10,
        isbn13: write.isbn13,
        // Quality (#45): the extension grades at import — an unparseable
        // extension stays null, never guessed (the regrade job re-grades
        // existing rows, like music's #41).
        quality: write.quality,
      });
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

    async findEditionByMediaItem(mediaItemId) {
      const [row] = await db
        .select({ id: schema.bookEditions.id, bookId: schema.bookEditions.bookId })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.mediaItemId, mediaItemId))
        .limit(1);
      return row ?? null;
    },

    async countEditionsForBook(bookId) {
      const rows = await db
        .select({ id: schema.bookEditions.id })
        .from(schema.bookEditions)
        .where(eq(schema.bookEditions.bookId, bookId));
      return rows.length;
    },

    deleteBook(id, movedToBookId) {
      return db.transaction(async (tx) => {
        await moveTitleProgress(tx, 'book', id, movedToBookId);
        const deleted = await tx
          .delete(schema.bookBooks)
          .where(eq(schema.bookBooks.id, id))
          .returning({ id: schema.bookBooks.id });
        return deleted.length > 0;
      });
    },

    async deleteSupersededEditionShells() {
      const linked = alias(schema.bookEditions, 'linked_editions');
      const deleted = await db
        .delete(schema.bookEditions)
        .where(
          and(
            isNull(schema.bookEditions.mediaItemId),
            isNull(schema.bookEditions.editionKey),
            // A row an import linked is not a shell (#639 review): it owns
            // a recorded file, and the pass that deletes superseded rows
            // must never undo the import.
            isNull(schema.bookEditions.libraryFileId),
            exists(
              db
                .select({ id: linked.id })
                .from(linked)
                .where(
                  and(
                    isNotNull(linked.mediaItemId),
                    or(
                      eq(linked.bookId, schema.bookEditions.bookId),
                      eq(linked.filePath, schema.bookEditions.filePath),
                    ),
                  ),
                ),
            ),
          ),
        )
        .returning({
          bookId: schema.bookEditions.bookId,
          // Its own book when that has a linked edition: then it is not empty.
          replacedInBookId: sql<string>`(
            select linked.book_id from book_editions linked
            where linked.media_item_id is not null
              and (linked.book_id = book_editions.book_id or linked.file_path = book_editions.file_path)
            order by linked.book_id = book_editions.book_id desc, linked.id
            limit 1
          )`,
        });
      return deleted;
    },
  };
}
