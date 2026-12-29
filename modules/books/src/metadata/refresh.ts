import { parsePreciseDate, type PreciseDate } from '@mediarr/shared';
import {
  BooksMetadataError,
  type BooksMetadataErrorReason,
  type BooksMetadataProvider,
} from './types.js';
import type { BooksRefreshStore } from './refresh-store.js';

/**
 * The provider answers that end the run when they come several times in a
 * row (#596 review, the identify job's #687 rule): while OpenLibrary
 * cannot be reached, times out or is rate-limiting, every further edition
 * would fail the same way — a large library made the sweep run for hours
 * on the shared worker. The editions wait anyway, and the next run picks
 * them up. One such answer alone says nothing about the next edition: a
 * single slow lookup must not end the run. The other reasons — an edition
 * that is gone, an unparseable answer — may be per-edition, and the run
 * goes on past them.
 */
const RUN_ENDING_REASONS: ReadonlySet<BooksMetadataErrorReason> = new Set([
  'unreachable',
  'timeout',
  'rate_limited',
]);
const MAX_FAILURES_IN_A_ROW = 3;

/**
 * Books metadata refresh (#596): fills the publish date the calendar places
 * books on. The review (#596) split the sweep in three, because nothing
 * writes the editions' key column and the books `add_book` creates carry no
 * editions at all:
 *
 *  - editions with an OpenLibrary key are fetched by it;
 *  - editions the library knows only by ISBN are fetched by the ISBN, and
 *    the key the lookup finds is stored with the date — but reprints
 *    repeat ISBNs, so an edition whose key another edition already holds
 *    takes the date alone (#596 review);
 *  - books without edition rows take their date from their work's
 *    editions (#596 review): the work's own first_publish_date is empty
 *    for nearly every work, the editions' are not.
 *
 * Scope: every edition and work-matched book — NOT gated on monitored, like
 * the music refresh and the movie refresh (#36). One lookup per title; the
 * OpenLibrary client's throttle paces the run.
 *
 * The parsed date is write-through but null-inclusive on a successful run:
 * a date OpenLibrary withdrew is gone, so a moved or withdrawn title follows
 * the provider instead of leaving the calendar on a stale date. A failed or
 * absent lookup keeps the stored values, like every other refresh here.
 */
export interface BooksMetadataRefreshSummary {
  editionsScanned: number;
  /** Provider answered for the edition (even when it reported no date). */
  editionsRefreshed: number;
  /** Provider said the edition is gone, or the provider failed for it. */
  editionsFailed: number;
  /** Rows that received a written value this run. */
  editionsUpdated: number;
  /** Work-matched books without editions scanned (#596 review). */
  booksScanned: number;
  /** Provider answered for the book's work (even when it reported no date). */
  booksRefreshed: number;
  /** Provider said the work is gone, or the provider failed for it. */
  booksFailed: number;
  /** Book rows that received a written value this run. */
  booksUpdated: number;
  /** Why the run ended before it had tried every title; absent when it did not. */
  endedReason?: BooksMetadataErrorReason;
}

export interface BooksMetadataRefreshOptions {
  /**
   * The shutdown signal (#596 review): the run stops between two titles
   * instead of holding its worker through a whole sweep — SIGTERM used to
   * wait for the entire refresh before the process could exit.
   */
  signal?: AbortSignal;
  /**
   * The daily scope (#596 review): a YYYY-MM-DD cutoff — only the titles
   * worth a daily look are asked for: the ones with no publish date, or
   * with one whose period reaches the cutoff (a future or recent date can
   * still be corrected; a month- or year-precision date counts as its
   * period's last day, so a date known as "2027" stays in scope until the
   * year is over). The titles with an older date wait for the full sweep.
   * Absent: the full sweep asks for every title.
   */
  cutoffDay?: string;
}

/**
 * One title the sweep can work on, from whichever of the review's three
 * cases it comes: a keyed edition, an edition the library knows by ISBN, or
 * a book without editions whose date comes from its work.
 */
type RefreshTask =
  | { kind: 'editionKey'; id: string; editionKey: string }
  | { kind: 'editionIsbn'; id: string; isbn: string }
  | { kind: 'bookWork'; id: string; workKey: string };

/** What one title's lookup and write did, for the summary's counters. */
interface TaskOutcome {
  /** Whether this title is an edition (keyed or ISBN) rather than a book. */
  edition: boolean;
  /** The provider answered (even when it reported no date). */
  refreshed: boolean;
  /** The row received a written value. */
  updated: boolean;
}

/**
 * The publish date of a book without editions (#596 review): the earliest
 * FULL date among the work's editions — but an edition with only a year or
 * a month earlier than that one means the book came out before, so that
 * one is returned with its precision instead, and a reprint of an old book
 * is not shown as new. Only partial dates among them: the earliest, at its
 * precision. Nothing parseable: null — a successful run writes the null
 * pair, and the dateless book stays out of the calendar rather than
 * landing on a guessed day.
 *
 * Stored dates are the first day of their period (year → 01-01, month →
 * -01), so comparing them as YYYY-MM-DD strings compares the periods'
 * starts; a partial that ties the earliest full date is not earlier than
 * it, and the full — the more precise — date wins.
 */
function pickEarliestPublishDate(rawDates: readonly unknown[]): PreciseDate | null {
  let earliestFull: PreciseDate | null = null;
  let earliestPartial: PreciseDate | null = null;
  for (const raw of rawDates) {
    const precise = parsePreciseDate(raw);
    if (precise === null) continue;
    const current = precise.precision === 'day' ? earliestFull : earliestPartial;
    if (current === null || precise.date < current.date) {
      if (precise.precision === 'day') {
        earliestFull = precise;
      } else {
        earliestPartial = precise;
      }
    }
  }
  if (earliestFull === null) {
    return earliestPartial;
  }
  if (earliestPartial !== null && earliestPartial.date < earliestFull.date) {
    return earliestPartial;
  }
  return earliestFull;
}

async function refreshTask(
  store: BooksRefreshStore,
  provider: BooksMetadataProvider,
  task: RefreshTask,
): Promise<TaskOutcome> {
  switch (task.kind) {
    case 'editionKey': {
      const meta = await provider.getEdition(task.editionKey);
      if (meta === null) {
        return { edition: true, refreshed: false, updated: false };
      }
      // Parsed, never guessed: an unparseable or absent date is a null
      // pair, and a successful run writes that null over the stored one.
      const precise = parsePreciseDate(meta.publishDate);
      const updated = await store.updateEditionPublishDate(task.id, task.editionKey, {
        publishDate: precise?.date ?? null,
        publishPrecision: precise?.precision ?? null,
      });
      return { edition: true, refreshed: true, updated };
    }
    case 'editionIsbn': {
      const meta = await provider.getEditionByIsbn(task.isbn);
      if (meta === null) {
        return { edition: true, refreshed: false, updated: false };
      }
      const precise = parsePreciseDate(meta.publishDate);
      // The key the lookup found is stored with the date (#596 review), so
      // later runs fetch the edition by its key instead of its ISBN.
      const updated = await store.updateEditionByIsbnMatch(task.id, task.isbn, {
        editionKey: meta.editionKey,
        publishDate: precise?.date ?? null,
        publishPrecision: precise?.precision ?? null,
      });
      return { edition: true, refreshed: true, updated };
    }
    case 'bookWork': {
      // The work's own first_publish_date is empty for nearly every work
      // (the #596 data check: a full date for 0 of 12), so the date comes
      // from the work's editions (#596 review) — and a work OpenLibrary
      // no longer knows answers not_found, which counts as this book's
      // failure like any other provider error.
      const editions = await provider.getWorkEditions(task.workKey);
      const precise = pickEarliestPublishDate(editions.map((edition) => edition.publishDate));
      const updated = await store.updateBookPublishDate(task.id, task.workKey, {
        publishDate: precise?.date ?? null,
        publishPrecision: precise?.precision ?? null,
      });
      return { edition: false, refreshed: true, updated };
    }
  }
}

export async function runBooksMetadataRefresh(
  store: BooksRefreshStore,
  provider: BooksMetadataProvider,
  options: BooksMetadataRefreshOptions = {},
): Promise<BooksMetadataRefreshSummary> {
  const summary: BooksMetadataRefreshSummary = {
    editionsScanned: 0,
    editionsRefreshed: 0,
    editionsFailed: 0,
    editionsUpdated: 0,
    booksScanned: 0,
    booksRefreshed: 0,
    booksFailed: 0,
    booksUpdated: 0,
  };

  const [keyed, isbnOnly, workBooks] = await Promise.all([
    store.listEditionsWithKey(options.cutoffDay),
    store.listEditionsWithoutKeyButWithIsbn(options.cutoffDay),
    store.listBooksWithoutEditions(options.cutoffDay),
  ]);

  const tasks: RefreshTask[] = [
    ...keyed.map((row) => ({
      kind: 'editionKey' as const,
      id: row.id,
      editionKey: row.editionKey,
    })),
    ...isbnOnly
      .map((row) => ({
        kind: 'editionIsbn' as const,
        id: row.id,
        // The ISBN-13 is the standard identifier; the ISBN-10 is the
        // fallback for the editions that carry only it.
        isbn: row.isbn13 ?? row.isbn10,
      }))
      .filter((task): task is { kind: 'editionIsbn'; id: string; isbn: string } => task.isbn !== null),
    ...workBooks.map((row) => ({
      kind: 'bookWork' as const,
      id: row.id,
      workKey: row.workKey,
    })),
  ];

  let endedReason: BooksMetadataErrorReason | null = null;
  let failuresInARow = 0;
  try {
    for (const task of tasks) {
      // Between two titles, never inside one (#596 review).
      options.signal?.throwIfAborted();
      const isEdition = task.kind !== 'bookWork';
      if (isEdition) {
        summary.editionsScanned += 1;
      } else {
        summary.booksScanned += 1;
      }
      let failure: BooksMetadataErrorReason | null = null;
      try {
        const outcome = await refreshTask(store, provider, task);
        if (outcome.refreshed) {
          if (isEdition) {
            summary.editionsRefreshed += 1;
            if (outcome.updated) {
              summary.editionsUpdated += 1;
            }
          } else {
            summary.booksRefreshed += 1;
            if (outcome.updated) {
              summary.booksUpdated += 1;
            }
          }
        } else {
          // The provider no longer knows this title: failed, never written.
          if (isEdition) {
            summary.editionsFailed += 1;
          } else {
            summary.booksFailed += 1;
          }
        }
      } catch (error) {
        // One title's provider failure never aborts the sweep — the same
        // isolation pattern as the music and movie refreshes and the
        // library-sync jobs. Anything that isn't a provider failure is a
        // bug; fail loudly.
        if (error instanceof BooksMetadataError) {
          if (isEdition) {
            summary.editionsFailed += 1;
          } else {
            summary.booksFailed += 1;
          }
          // Only the answers that mean the provider cannot be reached at
          // all count toward the consecutive-failure stop (#596 review).
          failure = RUN_ENDING_REASONS.has(error.reason) ? error.reason : null;
        } else {
          throw error;
        }
      }
      failuresInARow = failure === null ? 0 : failuresInARow + 1;
      if (failuresInARow === MAX_FAILURES_IN_A_ROW) {
        endedReason = failure;
        break;
      }
    }
  } catch (error) {
    if (options.signal?.aborted) {
      // The shutdown cut the run (#596 review): the titles not asked keep
      // their dates, and the next run picks them up. The partial summary
      // reports what the run did reach.
      return summary;
    }
    throw error;
  }
  if (endedReason !== null) {
    // The titles left keep their dates; the next run picks them up.
    summary.endedReason = endedReason;
  }
  return summary;
}