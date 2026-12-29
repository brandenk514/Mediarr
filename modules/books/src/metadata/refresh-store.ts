import { and, eq, isNotNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { DatePrecision } from '@mediarr/shared';

/**
 * Minimal persistence surface the books metadata-refresh engine (#596)
 * needs, so the sweep logic is testable without a live Postgres — same
 * pattern as MusicRefreshStore and MovieRefreshStore (#36).
 */

/** An edition row the refresh sweep can work with: its OpenLibrary key. */
export interface BooksRefreshRow {
  id: string;
  /** Non-null by construction — the store lists matched editions only. */
  editionKey: string;
}

/**
 * The publish-date columns a run may write; a successful run writes both,
 * null included, so a moved or withdrawn date follows the provider.
 */
export interface EditionPublishDateValues {
  publishDate: string | null;
  publishPrecision: DatePrecision | null;
}

export interface BooksRefreshStore {
  /** Every edition with an OpenLibrary edition key, in book-title order. */
  listEditionsWithKey(): Promise<BooksRefreshRow[]>;
  /**
   * Writes the publish date fetched for `editionKey`. False — without
   * writing — when the edition no longer carries that key: a re-match
   * during a refresh run must not get the old match's date (the guard the
   * movie refresh #519 established, per-module form of it).
   */
  updateEditionPublishDate(
    editionId: string,
    editionKey: string,
    values: EditionPublishDateValues,
  ): Promise<boolean>;
}

export function createBooksRefreshStore(db: MediarrDb): BooksRefreshStore {
  return {
    async listEditionsWithKey() {
      const rows = await db
        .select({
          id: schema.bookEditions.id,
          editionKey: schema.bookEditions.editionKey,
        })
        .from(schema.bookEditions)
        .innerJoin(
          schema.bookBooks,
          eq(schema.bookBooks.id, schema.bookEditions.bookId),
        )
        .where(isNotNull(schema.bookEditions.editionKey))
        .orderBy(schema.bookBooks.title);
      // The isNotNull filter can't narrow the Drizzle row type; the JS
      // filter both enforces it and gives TS the non-null edition key.
      return rows
        .filter((row) => row.editionKey !== null)
        .map((row) => ({ id: row.id, editionKey: row.editionKey as string }));
    },

    async updateEditionPublishDate(editionId, editionKey, values) {
      const [updated] = await db
        .update(schema.bookEditions)
        .set(values)
        .where(
          and(
            eq(schema.bookEditions.id, editionId),
            eq(schema.bookEditions.editionKey, editionKey),
          ),
        )
        .returning({ id: schema.bookEditions.id });
      return updated !== undefined;
    },
  };
}