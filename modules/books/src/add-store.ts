import { and, eq, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The write surface the add-author and add-book flows need (M16 slice D2,
 * issue #219): the MCP add tools track provider items that no media-server
 * sync or import has ever seen, and seed an author's first page of works
 * as file-less monitored books. Kept interface-first so the service logic
 * is testable without a live Postgres — same pattern as TvAddStore (#218).
 */

/** The columns an added author row carries: the provider key + name. */
export interface BooksTrackedAuthorInsert {
  authorKey: string;
  /** The provider's name — the wanted sweep matches releases against it. */
  name: string;
}

/** The columns an added book row carries: its parent, provider key, title. */
export interface BooksTrackedBookInsert {
  authorId: string;
  title: string;
  workKey: string;
  /** First-publish year; null when unknown (the work ref carries none). */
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
  /**
   * Tracked books with this exact title under one author and no provider
   * key yet: the library may already hold the book the add asks for. The
   * year rides along so the add flow can apply its proof rule.
   */
  findUnmatchedBooksByTitle(
    authorId: string,
    title: string,
  ): Promise<{ id: string; year: number | null }[]>;
  /**
   * Backfills a book's OpenLibrary work key from a certain title+year
   * match, only when null — an already-matched or user-confirmed key is
   * never overwritten; resolves true when THIS call wrote the key (the
   * backfillArtistMbid contract, #173).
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

    async createAuthorTracked(row) {
      const [created] = await db
        .insert(schema.bookAuthors)
        .values({ authorKey: row.authorKey, name: row.name, monitored: true })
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
          authorId: row.authorId,
          title: row.title,
          workKey: row.workKey,
          year: row.year,
          monitored: true,
        })
        .onConflictDoNothing({ target: schema.bookBooks.workKey })
        .returning({ id: schema.bookBooks.id });
      return created ?? null;
    },

    async findUnmatchedBooksByTitle(authorId, title) {
      return db
        .select({ id: schema.bookBooks.id, year: schema.bookBooks.year })
        .from(schema.bookBooks)
        .where(
          and(
            eq(schema.bookBooks.authorId, authorId),
            eq(schema.bookBooks.title, title),
            isNull(schema.bookBooks.workKey),
          ),
        );
    },

    async backfillBookWorkKey(bookId, workKey) {
      const updated = await db
        .update(schema.bookBooks)
        .set({ workKey })
        .where(and(eq(schema.bookBooks.id, bookId), isNull(schema.bookBooks.workKey)))
        .returning({ id: schema.bookBooks.id });
      return updated.length > 0;
    },
  };
}