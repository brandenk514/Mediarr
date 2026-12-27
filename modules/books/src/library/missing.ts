import { and, eq, isNotNull, notExists, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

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
