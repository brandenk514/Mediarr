import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { toPlacedName } from '@mediarr/shared';

/**
 * The write surface the add-author and add-book flows need (M16 slice D2,
 * issue #219): the MCP add tools track provider items that no media-server
 * sync or import has ever seen, and seed an author's first page of works
 * as file-less monitored books. Kept interface-first so the service logic
 * is testable without a live Postgres — same pattern as TvAddStore (#218).
 */

/** The columns an added author row carries: the provider key + name. */
export interface BooksTrackedAuthorInsert {
  /** The id for the row, for who stores it first (#616); a new one without it. */
  id?: string | undefined;
  authorKey: string;
  /** The provider's name — the wanted sweep matches releases against it. */
  name: string;
}

/** The columns an added book row carries: its parent, provider key, title. */
export interface BooksTrackedBookInsert {
  /** Whether Mediarr looks for it, which it does unless this says otherwise (#645). */
  monitored?: boolean | undefined;
  /** As for the author. */
  id?: string | undefined;
  authorId: string;
  title: string;
  workKey: string;
  /** First-publish year; null when unknown (the work ref carries none). */
  year: number | null;
}

/** What the add flows need to know about a book an author already has. */
export interface TrackedBook {
  id: string;
  title: string;
  workKey: string | null;
  year: number | null;
}

export interface BooksAddStore {
  /**
   * The tracked author holding a provider key, if any — the idempotency
   * lookup add_author answers `created: false` from, and add_book's
   * find-or-create step.
   */
  findAuthorByKey(authorKey: string): Promise<{ id: string } | null>;
  /**
   * Tracked authors with this name and no provider key yet. The import
   * writes no keys, so every author it created is one of these. Their name
   * may be the form a path can hold.
   */
  findUnmatchedAuthorsByName(name: string): Promise<{ id: string }[]>;
  /**
   * Gives an author its OpenLibrary key, only when it has none and no other
   * author holds it; resolves true when THIS call wrote the key.
   */
  backfillAuthorKey(authorId: string, authorKey: string): Promise<boolean>;
  /** The wanted sweep skips every book of an author who is not monitored. */
  isAuthorMonitored(authorId: string): Promise<boolean>;
  /**
   * Inserts a provider-tracked, monitored author with no file backing.
   * Null when another row already holds the key: the unique index on
   * author_key makes a concurrent add a no-op, never a constraint crash.
   * Everything else stays at its schema default — the quality profile is
   * null (the module default applies), the path null until a home is
   * assigned.
   */
  createAuthorTracked(row: BooksTrackedAuthorInsert): Promise<{ id: string } | null>;
  /**
   * The tracked book holding a provider key, if any — add_book's
   * idempotency lookup.
   */
  findBookByWorkKey(workKey: string): Promise<{ id: string } | null>;
  /**
   * Inserts a provider-tracked, monitored book with no editions. Null when
   * another row already holds the key: the unique index on work_key makes
   * a concurrent add a no-op — and doubles as the author-seed dedupe, so
   * re-adding an author never duplicates a seeded work. A zero-edition book
   * IS the wanted-book sweep's (#176) missing definition, so the seeded
   * book enters auto-search immediately.
   */
  createBookTracked(row: BooksTrackedBookInsert): Promise<{ id: string } | null>;
  /** The author's books: the library may already hold the one an add asks for. */
  listBooks(authorId: string): Promise<TrackedBook[]>;
  /**
   * Backfills a book's OpenLibrary work key from a certain title+year
   * match, only when null — an already-matched or user-confirmed key is
   * never overwritten, and a key another book holds is left there; resolves
   * true when THIS call wrote the key (the backfillArtistMbid contract,
   * #173).
   */
  backfillBookWorkKey(bookId: string, workKey: string): Promise<boolean>;
}

export function createBooksAddStore(db: MediarrDb): BooksAddStore {
  return {
    async findAuthorByKey(authorKey) {
      const [row] = await db
        .select({ id: schema.bookAuthors.id })
        .from(schema.bookAuthors)
        .where(eq(schema.bookAuthors.authorKey, authorKey))
        .limit(1);
      return row ?? null;
    },

    async findUnmatchedAuthorsByName(name) {
      return db
        .select({ id: schema.bookAuthors.id })
        .from(schema.bookAuthors)
        .where(
          and(
            inArray(schema.bookAuthors.name, [name, toPlacedName(name)]),
            isNull(schema.bookAuthors.authorKey),
          ),
        );
    },

    async backfillAuthorKey(authorId, authorKey) {
      // Conflict check first, as in backfillBookWorkKey.
      const [conflict] = await db
        .select({ id: schema.bookAuthors.id })
        .from(schema.bookAuthors)
        .where(and(eq(schema.bookAuthors.authorKey, authorKey), ne(schema.bookAuthors.id, authorId)))
        .limit(1);
      if (conflict !== undefined) {
        return false;
      }
      const updated = await db
        .update(schema.bookAuthors)
        .set({ authorKey })
        .where(and(eq(schema.bookAuthors.id, authorId), isNull(schema.bookAuthors.authorKey)))
        .returning({ id: schema.bookAuthors.id });
      return updated.length > 0;
    },

    async isAuthorMonitored(authorId) {
      const [row] = await db
        .select({ monitored: schema.bookAuthors.monitored })
        .from(schema.bookAuthors)
        .where(eq(schema.bookAuthors.id, authorId))
        .limit(1);
      return row?.monitored ?? false;
    },

    async createAuthorTracked(row) {
      const [created] = await db
        .insert(schema.bookAuthors)
        .values({ id: row.id, authorKey: row.authorKey, name: row.name, monitored: true })
        .onConflictDoNothing({ target: schema.bookAuthors.authorKey })
        .returning({ id: schema.bookAuthors.id });
      return created ?? null;
    },

    async findBookByWorkKey(workKey) {
      const [row] = await db
        .select({ id: schema.bookBooks.id })
        .from(schema.bookBooks)
        .where(eq(schema.bookBooks.workKey, workKey))
        .limit(1);
      return row ?? null;
    },

    async createBookTracked(row) {
      const [created] = await db
        .insert(schema.bookBooks)
        .values({
          id: row.id,
          authorId: row.authorId,
          title: row.title,
          workKey: row.workKey,
          year: row.year,
          monitored: row.monitored ?? true,
        })
        .onConflictDoNothing({ target: schema.bookBooks.workKey })
        .returning({ id: schema.bookBooks.id });
      return created ?? null;
    },

    async listBooks(authorId) {
      return db
        .select({
          id: schema.bookBooks.id,
          title: schema.bookBooks.title,
          workKey: schema.bookBooks.workKey,
          year: schema.bookBooks.year,
        })
        .from(schema.bookBooks)
        .where(eq(schema.bookBooks.authorId, authorId));
    },

    async backfillBookWorkKey(bookId, workKey) {
      // Conflict check first: work_key is UNIQUE, and a book that took the
      // key meanwhile must make this a no-op, not a constraint error
      // (mirrors backfillMovieTmdbId).
      const [conflict] = await db
        .select({ id: schema.bookBooks.id })
        .from(schema.bookBooks)
        .where(and(eq(schema.bookBooks.workKey, workKey), ne(schema.bookBooks.id, bookId)))
        .limit(1);
      if (conflict !== undefined) {
        return false;
      }
      const updated = await db
        .update(schema.bookBooks)
        .set({ workKey })
        .where(and(eq(schema.bookBooks.id, bookId), isNull(schema.bookBooks.workKey)))
        .returning({ id: schema.bookBooks.id });
      return updated.length > 0;
    },
  };
}