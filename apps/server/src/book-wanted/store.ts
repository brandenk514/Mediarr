import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { containsText, schema, type MediarrDb } from '@mediarr/db';
import { bookLacksFile, editionHasFile, missingBooks } from '@mediarr/module-books';
import {
  ASKED_AT,
  askedFor,
  dueForSearch,
  longestWaitingFirst,
  type WantedGetStore,
} from '../wanted-search/queue.js';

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

export interface BookWantedStore extends WantedGetStore<BookWantedRow> {
  /**
   * Missing books eligible for a search: monitored (author AND book, like
   * TV's series and episode, #297) and no edition has a file — the
   * has-file rule (#638) inverted, lifted to the edition level because the
   * books library's files live on the editions (#175). #26's posture rides
   * inside the rule: media-item-linked rows are managed by the
   * sync/attribution flow, never auto-searched. The MCP add flow seeds
   * file-less book rows the same way music's does (#219), so like music
   * (#161) a file-less book IS the missing state; a book with a file is
   * never re-searched — below-cutoff upgrades stay manual, like
   * #145/#161. Not searched within the cooldown; never-searched books sort
   * first, so a backlog of unmatchable releases can't starve the queue.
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
  const files = schema.bookEditions;
  const columns = {
    bookId: books.id,
    bookTitle: books.title,
    authorName: authors.name,
    authorQualityProfileId: authors.qualityProfileId,
    lastWantedSearchAt: books.lastWantedSearchAt,
  };

  return {
    async listWanted(cooldownBefore, limit, excludeIds) {
      return db
        .select(columns)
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

    async getTarget(id) {
      const [found] = await db
        .select({ row: columns, lacksFile: sql<boolean>`${bookLacksFile(db)}` })
        .from(books)
        .innerJoin(authors, eq(books.authorId, authors.id))
        .where(eq(books.id, id))
        .limit(1);
      if (found === undefined) {
        return null;
      }
      const graded = await db
        .select({ quality: files.quality })
        .from(files)
        .where(and(eq(files.bookId, id), editionHasFile()));
      return { ...found, qualities: graded.map(({ quality }) => quality) };
    },

    async ask({ q }, _now, searchedBefore, excludeIds) {
      const asked = await db
        .update(books)
        .set({ lastWantedSearchAt: ASKED_AT })
        .where(
          inArray(
            books.id,
            db
              .select({ id: books.id })
              .from(books)
              .innerJoin(authors, eq(books.authorId, authors.id))
              .where(
                and(
                  missingBooks(db),
                  containsText(q, authors.name, books.title),
                  dueForSearch(books, searchedBefore, excludeIds),
                ),
              ),
          ),
        )
        .returning({ id: books.id });
      return asked.length;
    },

    async askedIds() {
      const rows = await db
        .select({ id: books.id })
        .from(books)
        .innerJoin(authors, eq(books.authorId, authors.id))
        .where(and(missingBooks(db), askedFor(books)));
      return rows.map(({ id }) => id);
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