import { and, asc, count, eq, exists, isNotNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { artworkVersion, containsText, onPage, schema, type MediarrDb } from '@mediarr/db';
import {
  BOOK_FILE_QUALITY,
  BOOK_QUALITY,
  artworkUrl,
  mediaItemArtworkPath,
  type BookAuthorDto,
  type BookDto,
  type BookEditionDto,
  type BookFileQuality,
  type BookLibraryAuthorDto,
  type BookLibraryBookDto,
  type BookListItemDto,
  type BookQuality,
  type BookWantedEditionDto,
  type ListQuery,
} from '@mediarr/shared';
import { editionHasFile } from './has-file.js';
import { missingBooks } from './missing.js';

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
  /** The media-server item whose picture is the book's cover (#594). */
  coverItemId: string | null;
  /** The cover that Mediarr keeps (#644). */
  coverVersion: string | null;
}

/** An edition row inside a book detail (#46): no profile/author joins. */
export type BookEditionLibraryRow = Omit<
  BookEditionCandidateRow,
  'authorQualityProfileId' | 'authorName' | 'bookTitle' | 'coverItemId' | 'coverVersion'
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

/** A book with its cover and what is there of it (#594). */
export interface BookStatsRow extends BookLibraryRow {
  coverItemId: string | null;
  /** The cover that Mediarr keeps (#644). */
  coverVersion: string | null;
  hasFile: boolean;
  /** Null when no edition with a file has a known format. */
  formats: string[] | null;
  /** Held by the missing list (missingBooks). */
  missing: boolean;
}

export interface BooksLibraryStore {
  /**
   * Every edition row that has a file — the has-file rule (#638, gone mark
   * #639 review), so an edition whose file the scanner marked gone is no
   * candidate — the wanted candidates, by author and book. A search looks
   * at both names. The caller grades the rows, so they cannot be paged here.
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
  getAuthors(query?: ListQuery): Promise<BookLibraryAuthorDto[]>;
  /** How many authors getAuthors finds across all pages. */
  getAuthorCount(q?: string): Promise<number>;
  /** Every book, title order (#594). A search looks at the author and book names. */
  getBooks(query?: ListQuery): Promise<BookListItemDto[]>;
  /** How many books getBooks finds across all pages. */
  getBookCount(q?: string): Promise<number>;
  /** The books auto-search looks for (missingBooks), by author; searched like getBooks. */
  getMissingBooks(query?: ListQuery): Promise<BookListItemDto[]>;
  /** How many books getMissingBooks finds across all pages. */
  getMissingBookCount(q?: string): Promise<number>;
  /**
   * One author with its books (#46 detail); null when the author is
   * absent. Books year-order with unknown years last (Postgres asc
   * default), title breaks ties.
   */
  getAuthorWithBooks(authorId: string): Promise<{
    author: BookAuthorDto;
    books: BookLibraryBookDto[];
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
 * match the lists below (`coverItem`) and the tiles (the server's
 * titles/store.ts): the first by id.
 */
export function bookCoverUrl(
  editions: { id: string; mediaItemId: string | null; mediaItemThumbKey: string | null }[],
): string | null {
  const [first] = editions
    .filter((edition) => edition.mediaItemThumbKey !== null)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  return first?.mediaItemId ? mediaItemArtworkPath(first.mediaItemId) : null;
}

/** The cover that Mediarr keeps of a book (#644), or else the media server's. */
const coverOf = (bookId: string, version: string | null, mediaItemId: string | null) =>
  artworkUrl('book', bookId, 'cover', version) ??
  (mediaItemId === null ? null : mediaItemArtworkPath(mediaItemId));

/** Wanted rows carry the hierarchy context (#46); the edition fields pass through. */
export function toBookWantedEditionDto(
  row: BookEditionCandidateRow & Pick<BookWantedEditionDto, 'preferredQuality'>,
): BookWantedEditionDto {
  return {
    ...toBookEditionDto(row),
    authorName: row.authorName,
    bookTitle: row.bookTitle,
    coverUrl: coverOf(row.bookId, row.coverVersion, row.coverItemId),
    preferredQuality: row.preferredQuality,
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

export function toBookLibraryBookDto(row: BookStatsRow): BookLibraryBookDto {
  return {
    ...toBookDto(row),
    coverUrl: coverOf(row.id, row.coverVersion, row.coverItemId),
    hasFile: row.hasFile,
    formats: row.formats ?? [],
    missing: row.missing,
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
  const { bookAuthors, bookBooks, bookEditions, mediaItems } = schema;

  // Looked up per row in the select, so a page looks at only its own rows.
  const booksOfAuthor = (condition?: SQL) =>
    sql<number>`${db
      .select({ count: count(bookBooks.id) })
      .from(bookBooks)
      .where(and(eq(bookBooks.authorId, bookAuthors.id), condition))}`.mapWith(Number);
  /** The first edition by id that has a picture, like `bookCoverUrl`. */
  const coverItem = () =>
    sql<string | null>`${db
      .select({
        id: sql`(array_agg(${mediaItems.id} order by ${bookEditions.id}))[1]`,
      })
      .from(bookEditions)
      .innerJoin(mediaItems, eq(mediaItems.id, bookEditions.mediaItemId))
      .where(and(eq(bookEditions.bookId, bookBooks.id), isNotNull(mediaItems.thumbKey)))}`;
  const withFile = () => and(eq(bookEditions.bookId, bookBooks.id), editionHasFile());

  /** Books with their author, their cover and what is there of them. */
  function selectBooks() {
    return db
      .select({
        ...BOOK_COLUMNS,
        authorName: bookAuthors.name,
        coverItemId: coverItem(),
        coverVersion: artworkVersion('book', 'cover'),
        hasFile: sql<boolean>`${exists(
          db.select({ id: bookEditions.id }).from(bookEditions).where(withFile()),
        )}`,
        formats: sql<string[] | null>`${db
          .select({ formats: sql`array_agg(distinct ${bookEditions.format})` })
          .from(bookEditions)
          .where(and(withFile(), isNotNull(bookEditions.format)))}`,
        missing: sql<boolean>`${missingBooks(db)}`,
      })
      .from(bookBooks)
      .innerJoin(bookAuthors, eq(bookBooks.authorId, bookAuthors.id));
  }

  const toListItem = (row: BookStatsRow & { authorName: string }): BookListItemDto => ({
    ...toBookLibraryBookDto(row),
    authorName: row.authorName,
  });
  const bookMatches = (q?: string) => containsText(q, bookAuthors.name, bookBooks.title);

  async function countBooksWhere(condition?: SQL): Promise<number> {
    const [row] = await db
      .select({ count: count() })
      .from(bookBooks)
      .innerJoin(bookAuthors, eq(bookBooks.authorId, bookAuthors.id))
      .where(condition);
    return row?.count ?? 0;
  }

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
          coverItemId: coverItem(),
        coverVersion: artworkVersion('book', 'cover'),
        })
        .from(schema.bookEditions)
        .innerJoin(schema.bookBooks, eq(schema.bookEditions.bookId, schema.bookBooks.id))
        .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
        .where(
          and(
            // The has-file rule (#638, with the gone mark of #639 review):
            // an edition whose file the scanner marked gone is no candidate —
            // there is nothing on disk to upgrade.
            editionHasFile(),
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
          .select({
            ...AUTHOR_COLUMNS,
            bookCount: booksOfAuthor(),
            missingCount: booksOfAuthor(missingBooks(db)),
          })
          .from(schema.bookAuthors)
          .where(containsText(query.q, schema.bookAuthors.name))
          .orderBy(asc(schema.bookAuthors.name), asc(schema.bookAuthors.id))
          .$dynamic(),
        query,
      );
      return rows.map((row) => ({
        ...toBookAuthorDto(row),
        bookCount: row.bookCount,
        missingCount: row.missingCount,
      }));
    },

    async getAuthorCount(q) {
      return db.$count(schema.bookAuthors, containsText(q, schema.bookAuthors.name));
    },

    async getBooks(query = {}) {
      const rows = await onPage(
        selectBooks()
          .where(bookMatches(query.q))
          .orderBy(asc(bookBooks.title), asc(bookBooks.id))
          .$dynamic(),
        query,
      );
      return rows.map(toListItem);
    },

    async getBookCount(q) {
      return countBooksWhere(bookMatches(q));
    },

    async getMissingBooks(query = {}) {
      const rows = await onPage(
        selectBooks()
          .where(and(missingBooks(db), bookMatches(query.q)))
          .orderBy(asc(bookAuthors.name), asc(bookBooks.title), asc(bookBooks.id))
          .$dynamic(),
        query,
      );
      return rows.map(toListItem);
    },

    async getMissingBookCount(q) {
      return countBooksWhere(and(missingBooks(db), bookMatches(q)));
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
      const books = await selectBooks()
        .where(eq(schema.bookBooks.authorId, authorId))
        .orderBy(asc(schema.bookBooks.year), asc(schema.bookBooks.title));
      return { author: toBookAuthorDto(author), books: books.map(toBookLibraryBookDto) };
    },

    async getBookWithEditions(bookId) {
      const [row] = await db
        .select({
          book: BOOK_COLUMNS,
          authorName: schema.bookAuthors.name,
          qualityProfileName: schema.qualityProfiles.name,
          coverVersion: artworkVersion('book', 'cover'),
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
      const { coverVersion, ...rest } = row;
      return {
        ...rest,
        book: toBookDto(row.book),
        coverUrl: artworkUrl('book', bookId, 'cover', coverVersion) ?? bookCoverUrl(editions),
        editions: editions.map(toBookEditionDto),
      };
    },
  };
}