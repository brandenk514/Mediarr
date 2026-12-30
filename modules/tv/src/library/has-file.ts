import { and, isNotNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { schema } from '@mediarr/db';

/**
 * The has-file rule (issue #638): an episode counts as having a file when
 * its media_item_id is set, or when its file_path is set and the library
 * file it links to is not marked gone. This is the one condition the
 * calendar, the series surface, the upgrade candidates, the metadata
 * refresh, the wanted sweeps and the statistics mean by "in the library" —
 * before #638 every surface spelled it out, and the spellings could drift.
 *
 * A library file the scanner has marked gone (#637 — a second scan missed
 * it) is no file: the row still carries its path, but the file is not on
 * the disk, and the wanted searches must see the episode as missing again
 * (#639 review). A media-server item is the exception — a synced item is
 * the library's own word that the file is there — and a file that comes
 * back clears the mark itself, so the row counts again on its own.
 *
 * The rule exists twice on purpose, the way the released rule (#519) does:
 * `hasFile` answers it in JS for rows already fetched — the DTO's hasFile
 * flag and the series' with-file counts — while `tvEpisodeHasFile`
 * answers it in SQL, because the missing list, the sweeps and the
 * statistics filter rows in the database. has-file.test.ts pins both
 * forms against one case table so the two cannot drift.
 */

/** The stored file slots of a fetched episode row (#638). */
export interface EpisodeFileSlots {
  mediaItemId: string | null;
  filePath: string | null;
  /**
   * Whether the row's library-file link points at a file the scanner has
   * marked gone (#637). False for a row without the link — a row synced
   * from the media server carries no library file of its own.
   */
  libraryFileGone: boolean;
}

/** Whether a fetched episode row has a file (#638's JS form). */
export function hasFile(row: EpisodeFileSlots): boolean {
  if (row.mediaItemId !== null) {
    return true;
  }
  return row.filePath !== null && !row.libraryFileGone;
}

/**
 * The gone mark of the library file a row links to (#639 review): an
 * EXISTS over the row's library_file_id. A null link reads as "not gone"
 * — a row without the library file has no file to be gone — and the mark
 * the scanner clears when a file returns makes the row count again by
 * itself. Shared by the SQL form below and the queries that fetch rows
 * for the JS form.
 */
export function libraryFileGone(libraryFileId: SQLWrapper): SQL<boolean> {
  return sql<boolean>`exists (select 1 from library_files lf where lf.id = ${libraryFileId} and lf.gone_at is not null)`;
}

/**
 * Whether a player of Mediarr can open the library file a row links to: it
 * plays only what a scan found and is still there. That is less than having a
 * file, which an item of a media server is enough for.
 */
export function libraryFilePlays(libraryFileId: SQLWrapper): SQL<boolean> {
  return sql<boolean>`exists (select 1 from library_files lf where lf.id = ${libraryFileId} and lf.gone_at is null)`;
}

/**
 * The has-file rule as a SQL condition over tv_episodes (#638) — the
 * query-time mirror of `hasFile`. Both columns are nullable and the OR
 * reads NULL as "not set", which is the rule's own meaning; the file-path
 * branch carries the gone mark of the row's library file (#639 review).
 */
export function tvEpisodeHasFile(): SQL {
  const episodes = schema.tvEpisodes;
  return or(
    isNotNull(episodes.mediaItemId),
    and(
      isNotNull(episodes.filePath),
      sql`not (${libraryFileGone(episodes.libraryFileId)})`,
    ),
  ) as SQL;
}