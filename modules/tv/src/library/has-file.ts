import { isNotNull, or, type SQL } from 'drizzle-orm';
import { schema } from '@mediarr/db';

/**
 * The has-file rule (issue #638): an episode counts as having a file when
 * its file_path or its media_item_id is set. This is the one condition the
 * calendar, the series surface, the upgrade candidates, the metadata
 * refresh, the wanted sweeps and the statistics mean by "in the library" —
 * before #638 every surface spelled it out, and the spellings could drift.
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
}

/** Whether a fetched episode row has a file (#638's JS form). */
export function hasFile(row: EpisodeFileSlots): boolean {
  return row.filePath !== null || row.mediaItemId !== null;
}

/**
 * The has-file rule as a SQL condition over tv_episodes (#638) — the
 * query-time mirror of `hasFile`. Both columns are nullable and the OR
 * reads NULL as "not set", which is the rule's own meaning.
 */
export function tvEpisodeHasFile(): SQL {
  const episodes = schema.tvEpisodes;
  return or(isNotNull(episodes.filePath), isNotNull(episodes.mediaItemId)) as SQL;
}