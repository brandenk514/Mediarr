import type { TvEpisodeQuality } from '@mediarr/shared';
import { parseQuality } from '../import/filename.js';
import type { TvRegradeStore } from './regrade-store.js';

/**
 * Re-grade sweep for existing rows (issue #110): re-parses the quality
 * tokens of every tracked episode that has a file and rewrites the
 * stored quality when it differs. Idempotent — safe to run after
 * filename fixes, profile edits (which may warrant a fresh look at the
 * library) or a manual trigger. Unparseable filenames are left exactly
 * as they are: quality stays null unless a previous parse graded it,
 * and nothing is ever guessed or cleared on a guess.
 */

export interface TvRegradeSummary {
  /** Episode rows with a file path — the sweep's candidates. */
  episodesScanned: number;
  /** Rows whose stored quality changed (including null → graded). */
  episodesUpdated: number;
  /** Rows whose filename has no parseable quality — left untouched. */
  unparseable: number;
}

function sameQuality(a: TvEpisodeQuality | null, b: TvEpisodeQuality | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.resolution === b.resolution && a.source === b.source;
}

export async function runTvRegrade(store: TvRegradeStore): Promise<TvRegradeSummary> {
  const rows = await store.listEpisodesWithFile();

  let episodesUpdated = 0;
  let unparseable = 0;

  for (const row of rows) {
    const quality = parseQuality(row.filePath);
    if (quality === null) {
      // Never guessed: an unparseable filename neither grades nor clears.
      unparseable += 1;
      continue;
    }
    if (sameQuality(quality, row.quality)) {
      continue;
    }
    await store.updateEpisodeQuality(row.id, quality);
    episodesUpdated += 1;
  }

  return {
    episodesScanned: rows.length,
    episodesUpdated,
    unparseable,
  };
}