import {
  and,
  eq,
  exists,
  gte,
  isNotNull,
  isNull,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { DatePrecision } from '@mediarr/shared';

/**
 * Minimal persistence surface the books metadata-refresh engine (#596)
 * needs, so the sweep logic is testable without a live Postgres — same
 * pattern as MusicRefreshStore and MovieRefreshStore (#36).
 *
 * The review (#596) split the sweep in three, because nothing writes the
 * editions' key column and the books `add_book` creates carry no editions
 * at all: editions with a key are fetched by it, editions the library
 * knows only by ISBN are fetched by the ISBN (and the key stored with the
 * date), and books without editions take their date from their work.
 */

/** An edition row the refresh sweep can work with: its OpenLibrary key. */
export interface BooksRefreshRow {
  id: string;
  /** Non-null by construction — the store lists matched editions only. */
  editionKey: string;
}

/**
 * An edition row the refresh can work with by ISBN (#596 review): no key
 * to fetch by, but an ISBN the library holds — the /isbn/ lookup answers
 * with the edition's own record, and the run stores the key it finds.
 */
export interface BooksIsbnRefreshRow {
  id: string;
  isbn10: string | null;
  isbn13: string | null;
}

/** A tracked book without editions the refresh can work with (#596 review). */
export interface BooksWorkRefreshRow {
  id: string;
  /** Non-null by construction — the store lists work-matched books only. */
  workKey: string;
}

/**
 * The publish-date columns a run may write; a successful run writes both,
 * null included, so a moved or withdrawn date follows the provider.
 */
export interface EditionPublishDateValues {
  publishDate: string | null;
  publishPrecision: DatePrecision | null;
}

/**
 * What the ISBN lookup writes (#596 review): the edition's key with its
 * date — the key is what later runs fetch the edition by, unless another
 * edition already holds it (reprints repeat ISBNs), when the date alone
 * is written (#596 review).
 */
export interface EditionIsbnMatchValues extends EditionPublishDateValues {
  editionKey: string;
}

/**
 * The daily scope (#596 review) every list takes: a YYYY-MM-DD cutoff —
 * only the titles worth a daily look are asked for: the ones with no
 * publish date, or with one whose period reaches the cutoff (a future or
 * recent date can still be corrected, and a month- or year-precision date
 * counts as its period's last day, so a date known as "2027" stays in the
 * daily scope until that year is over — #596 review). The titles with an
 * older date wait for the full sweep. Absent: the full sweep asks for
 * everything.
 */
type CutoffDay = string | undefined;

export interface BooksRefreshStore {
  /** Every edition with an OpenLibrary edition key, in book-title order. */
  listEditionsWithKey(cutoffDay?: CutoffDay): Promise<BooksRefreshRow[]>;
  /**
   * Every edition WITHOUT a key but with an ISBN to fetch by (#596
   * review), in book-title order.
   */
  listEditionsWithoutKeyButWithIsbn(cutoffDay?: CutoffDay): Promise<BooksIsbnRefreshRow[]>;
  /**
   * Every book WITHOUT edition rows but with a work key (#596 review) —
   * the books `add_book` creates — in title order.
   */
  listBooksWithoutEditions(cutoffDay?: CutoffDay): Promise<BooksWorkRefreshRow[]>;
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
  /**
   * Writes the key and date the ISBN lookup found (#596 review) — but
   * only the date when another edition already holds that key: reprints
   * repeat ISBNs, so an epub and a pdf of one book go by the same ISBN and
   * the same edition key, and the key column is unique (#596 review).
   * False — without writing — when the edition no longer carries that
   * ISBN: the same re-match guard, on the identifier the lookup went by.
   */
  updateEditionByIsbnMatch(
    editionId: string,
    isbn: string,
    values: EditionIsbnMatchValues,
  ): Promise<boolean>;
  /**
   * Writes the work's publish date on a book without editions (#596
   * review). False — without writing — when the book no longer carries
   * that work key.
   */
  updateBookPublishDate(
    bookId: string,
    workKey: string,
    values: EditionPublishDateValues,
  ): Promise<boolean>;
}

/**
 * The daily-scope condition shared by the three lists (#596 review). The
 * columns are the editions' or the books' publish date and its precision —
 * the two date columns the scope bounds, both `data: string`, so
 * isNull()/gte() bind either.
 */
function dailyScope(
  column: typeof schema.bookEditions.publishDate | typeof schema.bookBooks.publishDate,
  precision:
    | typeof schema.bookEditions.publishPrecision
    | typeof schema.bookBooks.publishPrecision,
  cutoffDay: CutoffDay,
): SQL {
  if (cutoffDay === undefined) {
    // and()/or() are typed undefined-only-when-empty; the caller already
    // guarantees at least one other condition.
    return and() as SQL;
  }
  // A month- or year-precision date is stored as the first day of its
  // period (#596 review): a date known as "2027" sits as 2027-01-01 and
  // would leave the daily scope on January 15 — the full date would never
  // be fetched when it is announced, and nothing starts the full refresh
  // by itself. The cutoff therefore compares with the END of the period
  // the precision names — the year's or the month's last day — not the
  // stored first day. A day-precision date, or any other precision value,
  // compares as the day itself; the dateless titles are always in scope.
  const periodEnd = sql`case
    when ${precision} = 'year' then (date_trunc('year', ${column}) + interval '1 year' - interval '1 day')::date
    when ${precision} = 'month' then (date_trunc('month', ${column}) + interval '1 month' - interval '1 day')::date
    else ${column}
  end`;
  return or(isNull(column), gte(periodEnd, cutoffDay)) as SQL;
}

export function createBooksRefreshStore(db: MediarrDb): BooksRefreshStore {
  const editions = schema.bookEditions;
  const books = schema.bookBooks;

  return {
    async listEditionsWithKey(cutoffDay) {
      const rows = await db
        .select({
          id: editions.id,
          editionKey: editions.editionKey,
        })
        .from(editions)
        .innerJoin(books, eq(books.id, editions.bookId))
        .where(
          and(
            isNotNull(editions.editionKey),
            dailyScope(editions.publishDate, editions.publishPrecision, cutoffDay),
          ) as SQL,
        )
        .orderBy(books.title);
      // The isNotNull filter can't narrow the Drizzle row type; the JS
      // filter both enforces it and gives TS the non-null edition key.
      return rows
        .filter((row) => row.editionKey !== null)
        .map((row) => ({ id: row.id, editionKey: row.editionKey as string }));
    },

    async listEditionsWithoutKeyButWithIsbn(cutoffDay) {
      const rows = await db
        .select({
          id: editions.id,
          isbn10: editions.isbn10,
          isbn13: editions.isbn13,
        })
        .from(editions)
        .innerJoin(books, eq(books.id, editions.bookId))
        .where(
          and(
            isNull(editions.editionKey),
            or(isNotNull(editions.isbn10), isNotNull(editions.isbn13)),
            dailyScope(editions.publishDate, editions.publishPrecision, cutoffDay),
          ) as SQL,
        )
        .orderBy(books.title);
      // The OR filter can't narrow the Drizzle row type; the JS filter
      // both enforces it and gives TS an ISBN to fetch by.
      return rows.filter((row) => row.isbn10 !== null || row.isbn13 !== null);
    },

    async listBooksWithoutEditions(cutoffDay) {
      const rows = await db
        .select({
          id: books.id,
          workKey: books.workKey,
        })
        .from(books)
        .where(
          and(
            isNotNull(books.workKey),
            // A book that carries editions is answered by the edition-level
            // queries; the work-level date is for the books without one
            // (#596 review).
            notExists(
              db
                .select({ editionId: editions.id })
                .from(editions)
                .where(eq(editions.bookId, books.id)),
            ),
            dailyScope(books.publishDate, books.publishPrecision, cutoffDay),
          ) as SQL,
        )
        .orderBy(books.title);
      // The isNotNull filter can't narrow the Drizzle row type; the JS
      // filter both enforces it and gives TS the non-null work key.
      return rows
        .filter((row) => row.workKey !== null)
        .map((row) => ({ id: row.id, workKey: row.workKey as string }));
    },

    async updateEditionPublishDate(editionId, editionKey, values) {
      const [updated] = await db
        .update(editions)
        .set(values)
        .where(and(eq(editions.id, editionId), eq(editions.editionKey, editionKey)))
        .returning({ id: editions.id });
      return updated !== undefined;
    },

    async updateEditionByIsbnMatch(editionId, isbn, values) {
      // Reprints repeat ISBNs (#596 review): an epub and a pdf of one book
      // go by the same ISBN, so both lookups find the same edition key —
      // and the key column is unique. A second edition taking a key another
      // edition holds is not a provider error, and the violated constraint
      // used to end the whole run there, every day, leaving every book
      // after it dateless. The key is therefore written only while no
      // other edition holds it; when one does, the date alone is written
      // and the key stays with the first holder. One statement, so the
      // check and the write cannot interleave.
      const keyHeldElsewhere = exists(
        db
          .select({ id: editions.id })
          .from(editions)
          .where(and(eq(editions.editionKey, values.editionKey), ne(editions.id, editionId))),
      );
      const [updated] = await db
        .update(editions)
        .set({
          // Inside an UPDATE, the bare column reference is the row's
          // current value — kept when the key is held elsewhere.
          editionKey: sql`case when ${keyHeldElsewhere} then ${editions.editionKey} else ${values.editionKey} end`,
          publishDate: values.publishDate,
          publishPrecision: values.publishPrecision,
        })
        .where(
          and(
            eq(editions.id, editionId),
            // An ISBN-10 and an ISBN-13 value can never be equal (different
            // lengths), so the OR guards the column the lookup went by.
            or(eq(editions.isbn13, isbn), eq(editions.isbn10, isbn)),
          ),
        )
        .returning({ id: editions.id });
      return updated !== undefined;
    },

    async updateBookPublishDate(bookId, workKey, values) {
      const [updated] = await db
        .update(books)
        .set(values)
        .where(and(eq(books.id, bookId), eq(books.workKey, workKey)))
        .returning({ id: books.id });
      return updated !== undefined;
    },
  };
}