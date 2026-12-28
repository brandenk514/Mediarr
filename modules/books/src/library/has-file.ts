import { isNotNull, or, type SQL } from 'drizzle-orm';
import { schema } from '@mediarr/db';

/**
 * The has-file rule (issue #638) for books: an EDITION has a file when its
 * file_path or its media_item_id is set. The books library's files live on
 * the editions (#175), so a book is in the library when one of its
 * editions has one — that is the condition the missing-book rule, the
 * Home row and the statistics mean by it.
 *
 * Only the SQL form exists here for now: nothing fetches book rows and
 * asks the question in JS yet. When one does, add the JS form and pin it
 * next to this in has-file.test.ts, the way the released rule (#519)
 * pins both of its forms.
 */

/** The has-file rule as a SQL condition over book_editions (#638). */
export function editionHasFile(): SQL {
  const editions = schema.bookEditions;
  return or(isNotNull(editions.filePath), isNotNull(editions.mediaItemId)) as SQL;
}