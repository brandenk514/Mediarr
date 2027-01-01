import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/**
 * Whether a row without a library file still has the one of an older library
 * that waits to be matched to the media folders (issue #648).
 */
export function hasOldFile(
  module: 'movies' | 'tv' | 'music' | 'books',
  row: { id: SQLWrapper; filePath: SQLWrapper; libraryFileId: SQLWrapper },
): SQL<boolean> {
  return sql<boolean>`(${row.libraryFileId} is null and ${row.filePath} is not null and exists (
    select 1 from library_old_files old where old.module = ${module} and old.row_id = ${row.id}))`;
}
