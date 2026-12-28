import { and, isNotNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { schema } from '@mediarr/db';

/**
 * The has-file rule (issue #638) for books: an EDITION has a file when its
 * media_item_id is set, or when its file_path is set and the library file
 * it links to is not marked gone. The books library's files live on
 * the editions (#175), so a book is in the library when one of its
 * editions has one — that is the condition the missing-book rule, the
 * Home row and the statistics mean by it.
 *
 * A library file the scanner has marked gone (#637 — a second scan missed
 * it) is no file (#639 review): the edition still carries its path, but
 * the file is not on the disk. A media-server item is the exception, and
 * a file that comes back clears the mark itself.
 *
 * Only the SQL form exists here for now: nothing fetches book rows and
 * asks the question in JS yet. When one does, add the JS form and pin it
 * next to this in has-file.test.ts, the way the released rule (#519)
 * pins both of its forms.
 */

/**
 * The gone mark of the library file a row links to (#639 review): an
 * EXISTS over the row's library_file_id. A null link reads as "not gone"
 * — a row without the library file has no file to be gone — and the mark
 * the scanner clears when a file returns makes the row count again by
 * itself. The movies module carries the same helper; the modules are
 * self-contained workspaces, so it is duplicated deliberately.
 */
export function libraryFileGone(libraryFileId: SQLWrapper): SQL<boolean> {
  return sql<boolean>`exists (select 1 from library_files lf where lf.id = ${libraryFileId} and lf.gone_at is not null)`;
}

/** The has-file rule as a SQL condition over book_editions (#638). */
export function editionHasFile(): SQL {
  const editions = schema.bookEditions;
  return or(
    isNotNull(editions.mediaItemId),
    and(
      isNotNull(editions.filePath),
      sql`not (${libraryFileGone(editions.libraryFileId)})`,
    ),
  ) as SQL;
}