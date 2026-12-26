import { and, asc, eq, inArray, isNotNull, notExists, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { dueForSearch, longestWaitingFirst } from '../wanted-search/queue.js';

/**
 * The tracked-book population (#510): books of monitored authors, the book
 * itself monitored (#297's scope) — the base the have/missing counts run
 * over. Exported as a condition builder so the statistics overview (#261)
 * counts with the sweep's rule instead of a copy that can drift.
 */
export function trackedBooks(): SQL {
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(
    eq(schema.bookAuthors.monitored, true),
    eq(schema.bookBooks.monitored, true),
  ) as SQL;
}

/**
 * The missing-book rule the sweep uses (#510's books rule): tracked, not
 * matched to a synced media-server item and carrying no file — #26's
 * posture lifted to the edition level because the books library's files
 * live on the editions (#175): a book is missing when NO edition has a
 * file_path, and not sync-managed when NO edition has a media_item_id.
 * Exported without the sweep's search cooldown so the statistics overview
 * (#261) counts with it. The db builds the edition-level EXISTS subqueries
 * the rule needs.
 */
export function missingBooks(db: MediarrDb): SQL {
  const books = schema.bookBooks;
  const editions = schema.bookEditions;
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(
    trackedBooks(),
    notExists(
      db
        .select({ editionId: editions.id })
        .from(editions)
        .where(and(eq(editions.bookId, books.id), isNotNull(editions.filePath))),
    ),
    notExists(
      db
        .select({ editionId: editions.id })
        .from(editions)
        .where(and(eq(editions.bookId, books.id), isNotNull(editions.mediaItemId))),
    ),
  ) as SQL;
}

/**
 * Persistence surface for the wanted-book sweep (#176): which books are
 * missing and when the sweep last looked at each. Mirrors the wanted-album
 * store (#161) — but the books library is one level deeper and its files
 * live on the editions, so "missing" is an edition-level check the store
 * answers with EXISTS subqueries. Never-searched books sort first
 * (coalesced to -infinity), then least-recently-searched, then oldest
 * tracked — the same backlog-rotation posture as the other sweeps.
 */
export interface BookWantedRow {
  bookId: string;
  bookTitle: string;
  authorName: string;
  /** The book's author's assigned profile; null → the module's default (#45). */
  authorQualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface BookWantedStore {
  /**
   * Missing books eligible for a search: monitored (author AND book, like
   * TV's series and episode, #297), not matched to a
   * synced media-server item and carrying no file — the same missing
   * definition the movie sweep uses (#26's posture: media-item-linked rows
   * are managed by the sync/attribution flow, never auto-searched), lifted
   * to the edition level because the books library's files live on the
   * editions: a book is missing when NO edition has a file_path, and not
   * sync-managed when NO edition has a media_item_id (the #175 import
   * engine writes both columns together). The MCP add flow seeds file-less
   * book rows the same way music's does (#219), so like music (#161) a
   * file-less book IS the missing state; a book with a file is never
   * re-searched — below-cutoff upgrades stay manual, like #145/#161. Not
   * searched within the cooldown; never-searched books sort first, so a
   * backlog of unmatchable releases can't starve the queue.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<BookWantedRow[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(bookIds: string[], at: Date): Promise<void>;
}

export function createBookWantedStore(db: MediarrDb): BookWantedStore {
  const books = schema.bookBooks;
  const authors = schema.bookAuthors;

  return {
    async listWanted(cooldownBefore, limit, excludeIds) {
      return db
        .select({
          bookId: books.id,
          bookTitle: books.title,
          authorName: authors.name,
          authorQualityProfileId: authors.qualityProfileId,
          lastWantedSearchAt: books.lastWantedSearchAt,
        })
        .from(books)
        .innerJoin(authors, eq(books.authorId, authors.id))
        .where(
          and(
            missingBooks(db),
            dueForSearch(books, cooldownBefore, excludeIds),
          ),
        )
        .orderBy(longestWaitingFirst(books), asc(books.createdAt))
        .limit(limit);
    },

    async markSearched(bookIds, at) {
      if (bookIds.length === 0) {
        return;
      }
      await db
        .update(books)
        .set({ lastWantedSearchAt: at })
        .where(inArray(books.id, bookIds));
    },
  };
}