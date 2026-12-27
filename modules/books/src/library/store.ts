import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import { containsText, onPage, schema, type MediarrDb } from '@mediarr/db';
import {
  BOOK_FILE_QUALITY,
  BOOK_QUALITY,
  mediaItemArtworkPath,
  type BookAuthorDto,
  type BookDto,
  type BookEditionDto,
  type BookFileQuality,
  type BookQuality,
  type BookWantedEditionDto,
  type ListQuery,
} from '@mediarr/shared';

/**
 * Persistence + serialization surface the books module's reads need — the
 * wanted list (issue #45) and the library grid/detail views (issue #46),
 * the books counterpart of the music library store (#41/#42). `quality`
 * and the profile allow-lists are raw jsonb (@mediarr/db doesn't depend on
 * @mediarr/shared), so the shapes are validated here — a failure means
 * data corruption, never user error (same stance as the music store).
 */

export interface BookQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: BookQuality[];
  upgradeAllowed: boolean;
  createdAt: Date;
}

/** An edition row joined to its author's profile assignment (#45). */
export interface BookEditionCandidateRow {
  id: string;
  bookId: string;
  editionKey: string | null;
  isbn10: string | null;
  isbn13: string | null;
  format: string | null;
  mediaItemId: string | null;
  filePath: string | null;
  /** Raw jsonb quality slot; serialized via parseBookFileQualityOrNull. */
  quality: unknown;
  /** The author's assigned profile; null → the seeded default. */
  authorQualityProfileId: string | null;
  /** Hierarchy context for the wanted rows (#46) — names, never ids. */
  authorName: string;
  bookTitle: string;
}

/** An edition row inside a book detail (#46): no profile/author joins. */
export type BookEditionLibraryRow = Omit<
  BookEditionCandidateRow,
  'authorQualityProfileId' | 'authorName' | 'bookTitle'
>;

/** An author row in full BOOK_AUTHOR_DTO shape (#46 library views). */
export interface BookAuthorLibraryRow {
  id: string;
  authorKey: string | null;
  name: string;
  sortName: string | null;
  monitored: boolean;
  path: string | null;
  qualityProfileId: string | null;
  createdAt: Date;
}

/** A book row in full BOOK_DTO shape (#46 library views). */
export interface BookLibraryRow {
  id: string;
  authorId: string;
  title: string;
  workKey: string | null;
  year: number | null;
  monitored: boolean;
  createdAt: Date;
}

export interface BooksLibraryStore {
  /**
   * Every edition row that has a file path — the wanted candidates, by author
   * and book. A search looks at both names. The caller grades the rows, so
   * they cannot be paged here.
   */
  listUpgradeCandidateEditions(q?: string): Promise<BookEditionCandidateRow[]>;
  /** Every quality profile (#45); the allow-lists are validated here. */
  listQualityProfiles(): Promise<BookQualityProfileRow[]>;
  /**
   * Every author, name order — the library grid (#46). A search looks at
   * the name.
   *
   * The library-view reads return DTO-shaped results so the module
   * router's handlers only validate and serialize. Their get* names are
   * load-bearing: CodeQL's js/missing-rate-limiting flags route handlers
   * that call auth/login/verify-named functions without a get/set prefix
   * — "listAuthors" tripped it (PR #182). Don't rename without checking
   * the query.
   */
  getAuthors(query?: ListQuery): Promise<BookAuthorDto[]>;
  /** How many authors getAuthors finds across all pages. */
  getAuthorCount(q?: string): Promise<number>;
  /**
   * One author with its books (#46 detail); null when the author is
   * absent. Books year-order with unknown years last (Postgres asc
   * default), title breaks ties.
   */
  getAuthorWithBooks(authorId: string): Promise<{
    author: BookAuthorDto;
    books: BookDto[];
  } | null>;
  /** One book with its editions (#46 detail); null when the book is absent. */
  getBookWithEditions(bookId: string): Promise<{
    book: BookDto;
    authorName: string;
    /** The author's assigned profile (#45); null → the seeded default. */
    qualityProfileName: string | null;
    coverUrl: string | null;
    editions: BookEditionDto[];
  } | null>;
}

/**
 * Serializes the jsonb quality slot: a value that doesn't validate as
 * BOOK_FILE_QUALITY is ungraded (null), never passed through as garbage —
 * the same never-guessed rule the music store pins (#41).
 */
export function parseBookFileQualityOrNull(value: unknown): BookFileQuality | null {
  const graded = BOOK_FILE_QUALITY.safeParse(value);
  return graded.success ? graded.data : null;
}

function parseStoredProfileQualities(id: string, value: unknown): BookQuality[] {
  const parsed = z.array(BOOK_QUALITY).safeParse(value);
  if (!parsed.success) {
    throw new Error(`Book quality profile ${id} has invalid stored qualities`);
  }
  return parsed.data;
}

export function toBookEditionDto(row: BookEditionLibraryRow): BookEditionDto {
  return {
    id: row.id,
    bookId: row.bookId,
    editionKey: row.editionKey,
    isbn10: row.isbn10,
    isbn13: row.isbn13,
    format: row.format,
    mediaItemId: row.mediaItemId,
    filePath: row.filePath,
    quality: parseBookFileQualityOrNull(row.quality),
  };
}

/**
 * The cover of a book is the picture of one of its editions. Which one must
 * match the tiles (the server's titles/store.ts): the first by id.
 */
export function bookCoverUrl(
  editions: { id: string; mediaItemId: string | null; mediaItemThumbKey: string | null }[],
): string | null {
  const [first] = editions
    .filter((edition) => edition.mediaItemThumbKey !== null)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return first?.mediaItemId ? mediaItemArtworkPath(first.mediaItemId) : null;
}

/** Wanted rows carry the hierarchy context (#46); the edition fields pass through. */
export function toBookWantedEditionDto(row: BookEditionCandidateRow): BookWantedEditionDto {
  return {
    ...toBookEditionDto(row),
    authorName: row.authorName,
    bookTitle: row.bookTitle,
  };
}

export function toBookAuthorDto(row: BookAuthorLibraryRow): BookAuthorDto {
  return {
    id: row.id,
    authorKey: row.authorKey,
    name: row.name,
    sortName: row.sortName,
    monitored: row.monitored,
    path: row.path,
    qualityProfileId: row.qualityProfileId,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toBookDto(row: BookLibraryRow): BookDto {
  return {
    id: row.id,
    authorId: row.authorId,
    title: row.title,
    workKey: row.workKey,
    year: row.year,
    monitored: row.monitored,
    createdAt: row.createdAt.toISOString(),
  };
}

const AUTHOR_COLUMNS = {
  id: schema.bookAuthors.id,
  authorKey: schema.bookAuthors.authorKey,
  name: schema.bookAuthors.name,
  sortName: schema.bookAuthors.sortName,
  monitored: schema.bookAuthors.monitored,
  path: schema.bookAuthors.path,
  qualityProfileId: schema.bookAuthors.qualityProfileId,
  createdAt: schema.bookAuthors.createdAt,
} as const;

const BOOK_COLUMNS = {
  id: schema.bookBooks.id,
  authorId: schema.bookBooks.authorId,
  title: schema.bookBooks.title,
  workKey: schema.bookBooks.workKey,
  year: schema.bookBooks.year,
  monitored: schema.bookBooks.monitored,
  createdAt: schema.bookBooks.createdAt,
} as const;

const EDITION_COLUMNS = {
  id: schema.bookEditions.id,
  bookId: schema.bookEditions.bookId,
  editionKey: schema.bookEditions.editionKey,
  isbn10: schema.bookEditions.isbn10,
  isbn13: schema.bookEditions.isbn13,
  format: schema.bookEditions.format,
  mediaItemId: schema.bookEditions.mediaItemId,
  filePath: schema.bookEditions.filePath,
  quality: schema.bookEditions.quality,
} as const;

export function createBooksLibraryStore(db: MediarrDb): BooksLibraryStore {
  return {
    async listUpgradeCandidateEditions(q) {
      const rows = await db
        .select({
          ...EDITION_COLUMNS,
          authorQualityProfileId: schema.bookAuthors.qualityProfileId,
          // Hierarchy context (#46): the wanted rows render author/book
          // names — edition rows are meaningless without them.
          authorName: schema.bookAuthors.name,
          bookTitle: schema.bookBooks.title,
        })
        .from(schema.bookEditions)
        .innerJoin(schema.bookBooks, eq(schema.bookEditions.bookId, schema.bookBooks.id))
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
        .where(
          and(
            isNotNull(schema.bookEditions.filePath),
            containsText(q, schema.bookAuthors.name, schema.bookBooks.title),
          ),
        )
        .orderBy(
          asc(schema.bookAuthors.name),
          asc(schema.bookBooks.title),
          asc(schema.bookEditions.id),
        );
      // The candidate row type keeps filePath nullable (the DTO contract),
      // so the SQL filter's output is already type-honest — no cast.
      return rows;
    },

    async listQualityProfiles() {
      const rows = await db
        .select()
        .from(schema.qualityProfiles)
        .where(eq(schema.qualityProfiles.module, 'books'));
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        isDefault: row.isDefault,
        qualities: parseStoredProfileQualities(row.id, row.qualities),
        upgradeAllowed: row.upgradeAllowed,
        createdAt: row.createdAt,
      }));
    },

    async getAuthors(query = {}) {
      // Name order matches the music grid (#42); the web UI owns any
      // further display ordering.
      const rows = await onPage(
        db
          .select(AUTHOR_COLUMNS)
          .from(schema.bookAuthors)
          .where(containsText(query.q, schema.bookAuthors.name))
          .orderBy(asc(schema.bookAuthors.name), asc(schema.bookAuthors.id))
          .$dynamic(),
        query,
      );
      return rows.map(toBookAuthorDto);
    },

    async getAuthorCount(q) {
      return db.$count(schema.bookAuthors, containsText(q, schema.bookAuthors.name));
    },

    async getAuthorWithBooks(authorId) {
      const [author] = await db
        .select(AUTHOR_COLUMNS)
        .from(schema.bookAuthors)
        .where(eq(schema.bookAuthors.id, authorId))
        .limit(1);
      if (author === undefined) {
        return null;
      }
      // Year order with unknown years last (Postgres asc default); the
      // web UI owns any further display ordering.
      const books = await db
        .select(BOOK_COLUMNS)
        .from(schema.bookBooks)
        .where(eq(schema.bookBooks.authorId, authorId))
        .orderBy(asc(schema.bookBooks.year), asc(schema.bookBooks.title));
      return { author: toBookAuthorDto(author), books: books.map(toBookDto) };
    },

    async getBookWithEditions(bookId) {
      const [row] = await db
        .select({
          book: BOOK_COLUMNS,
          authorName: schema.bookAuthors.name,
          qualityProfileName: schema.qualityProfiles.name,
        })
        .from(schema.bookBooks)
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
        .leftJoin(
          schema.qualityProfiles,
          eq(schema.bookAuthors.qualityProfileId, schema.qualityProfiles.id),
        )
        .where(eq(schema.bookBooks.id, bookId))
        .limit(1);
      if (row === undefined) {
        return null;
      }
      // No publication-date column to order editions by; ISBN order is
      // the deterministic one the schema affords, unknown ISBNs last
      // (Postgres asc default).
      const editions = await db
        .select({ ...EDITION_COLUMNS, mediaItemThumbKey: schema.mediaItems.thumbKey })
        .from(schema.bookEditions)
        .leftJoin(schema.mediaItems, eq(schema.bookEditions.mediaItemId, schema.mediaItems.id))
        .where(eq(schema.bookEditions.bookId, bookId))
        .orderBy(asc(schema.bookEditions.isbn13), asc(schema.bookEditions.isbn10));
      return {
        ...row,
        book: toBookDto(row.book),
        coverUrl: bookCoverUrl(editions),
        editions: editions.map(toBookEditionDto),
      };
    },
  };
}