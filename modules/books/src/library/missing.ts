import { and, eq, notExists, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { editionHasFile } from './has-file.js';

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
 * The missing-book rule the sweep uses (#510's books rule): tracked and no
 * edition has a file — the has-file rule (#638) inverted, lifted to the
 * edition level because the books library's files live on the editions
 * (#175). #26's posture rides inside the rule: media-item-linked editions
 * are managed by the sync/attribution flow, never auto-searched. Exported
 * without the sweep's search cooldown so the statistics overview (#261)
 * counts with it. The db builds the edition-level EXISTS subquery the rule
 * needs.
 */
export function missingBooks(db: MediarrDb): SQL {
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(trackedBooks(), bookLacksFile(db)) as SQL;
}

/** The same rule for a book that nobody monitors, which can be asked for by hand (#595). */
export function bookLacksFile(db: MediarrDb): SQL {
  const books = schema.bookBooks;
  const editions = schema.bookEditions;
  return notExists(
    db
      .select({ editionId: editions.id })
      .from(editions)
      .where(and(eq(editions.bookId, books.id), editionHasFile())),
  );
}
