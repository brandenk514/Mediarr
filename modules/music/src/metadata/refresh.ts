import {
  clearTitleYearMatch,
  foldTitle,
  parsePreciseDate,
  type MusicReleaseGroupSearchHit,
} from '@mediarr/shared';
import {
  MusicMetadataError,
  type MusicMetadataErrorReason,
  type MusicMetadataProvider,
} from './types.js';
import type { MusicRefreshStore, MusicUnmatchedAlbumRow } from './refresh-store.js';

/**
 * The provider answers that end the run when they come several times in a
 * row (#596 review, the identify job's #687 rule): while MusicBrainz
 * cannot be reached, times out or is rate-limiting, every further album
 * would fail the same way — a large library made the sweep run for hours
 * on the shared worker. The albums wait anyway, and the next run picks
 * them up. One such answer alone says nothing about the next album: a
 * single slow lookup must not end the run. The other reasons — a group
 * that is gone, an unparseable answer — may be per-album, and the run
 * goes on past them.
 */
const RUN_ENDING_REASONS: ReadonlySet<MusicMetadataErrorReason> = new Set([
  'unreachable',
  'timeout',
  'rate_limited',
]);
const MAX_FAILURES_IN_A_ROW = 3;

/**
 * Music metadata refresh (#596): fills the release date the calendar
 * places albums on, for every album matched to a MusicBrainz release
 * group, so the cross-module calendar has dates to work with and existing
 * libraries fill without a manual step.
 *
 * Scope: every album with a provider id — NOT gated on monitored, unlike
 * the wanted sweep, the way the movie refresh (#36) is not. One release-
 * group lookup per album; the MusicBrainz client's throttle paces the run.
 * The cover art is not fetched (#596 review): the refresh throws it away,
 * and at the client's one-per-second throttle the extra CASA request is
 * what turns a large sweep into hours.
 *
 * The parsed date is write-through but null-inclusive on a successful run:
 * a date MusicBrainz withdrew is gone, so a moved or withdrawn release
 * follows the provider instead of leaving the calendar on a stale date. A
 * failed or absent lookup keeps the stored values, like every other
 * refresh here.
 */
export interface MusicMetadataRefreshSummary {
  albumsScanned: number;
  /** Provider answered for the album (even when it reported no date). */
  albumsRefreshed: number;
  /** Provider said the group is gone, or the provider failed for it. */
  albumsFailed: number;
  /** Rows that received a written value this run. */
  albumsUpdated: number;
  /** Why the run ended before it had tried every album; absent when it did not. */
  endedReason?: MusicMetadataErrorReason;
}

export interface MusicMetadataRefreshOptions {
  /**
   * The shutdown signal (#596 review): the run stops between two albums
   * instead of holding its worker through a whole sweep — SIGTERM used to
   * wait for the entire refresh before the process could exit.
   */
  signal?: AbortSignal;
  /**
   * The daily scope (#596 review): a YYYY-MM-DD cutoff — only the albums
   * worth a daily look are asked for: the ones with no release date, or
   * with one whose period reaches the cutoff (a future or recent date can
   * still be corrected; a month- or year-precision date counts as its
   * period's last day, so an album announced for "2027" stays in scope
   * until the year is over). The albums with an older date wait for the
   * full sweep. Absent: the full sweep asks for every matched album.
   */
  cutoffDay?: string;
}

export async function runMusicMetadataRefresh(
  store: MusicRefreshStore,
  provider: MusicMetadataProvider,
  options: MusicMetadataRefreshOptions = {},
): Promise<MusicMetadataRefreshSummary> {
  const summary: MusicMetadataRefreshSummary = {
    albumsScanned: 0,
    albumsRefreshed: 0,
    albumsFailed: 0,
    albumsUpdated: 0,
  };

  const albums = await store.listAlbumsWithReleaseGroup(options.cutoffDay);
  let endedReason: MusicMetadataErrorReason | null = null;
  let failuresInARow = 0;
  try {
    for (const album of albums) {
      // Between two albums, never inside one (#596 review).
      options.signal?.throwIfAborted();
      summary.albumsScanned += 1;
      let failure: MusicMetadataErrorReason | null = null;
      try {
        // The refresh discards the cover art, so the CASA request stays
        // out (#596 review).
        const meta = await provider.getAlbum(album.releaseGroupId, { includeCoverArt: false });
        if (meta === null) {
          summary.albumsFailed += 1;
        } else {
          // Parsed, never guessed: an unparseable or absent date is a null
          // pair, and a successful run writes that null over the stored one.
          const precise = parsePreciseDate(meta.firstReleaseDate);
          const updated = await store.updateAlbumReleaseDate(album.id, album.releaseGroupId, {
            firstReleaseDate: precise?.date ?? null,
            firstReleasePrecision: precise?.precision ?? null,
          });
          if (updated) {
            summary.albumsUpdated += 1;
          }
          summary.albumsRefreshed += 1;
        }
      } catch (error) {
        // One album's provider failure never aborts the sweep — the same
        // isolation pattern as the movie refresh and library-sync jobs.
        // Anything that isn't a provider failure is a bug; fail loudly.
        if (error instanceof MusicMetadataError) {
          summary.albumsFailed += 1;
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
      // The shutdown cut the run (#596 review): the albums not asked keep
      // their dates, and the next run picks them up. The partial summary
      // reports what the run did reach.
      return summary;
    }
    throw error;
  }
  if (endedReason !== null) {
    // The albums left keep their dates; the next run picks them up.
    summary.endedReason = endedReason;
  }
  return summary;
}

/**
 * The release-group backfill (#642): the ids that follow the library.
 * Identification fills artists, albums and tracks from tags and folders
 * alone — a first scan of 50,000 tracks never waits on MusicBrainz — and
 * this sweep gives the albums it could not key from tags their release
 * group: one search per album ("which group is this album", by artist and
 * title), clear matches only, set-when-null. The date refresh runs right
 * after it in the same job, so an album matched here gets its calendar
 * date in the same run — this sweep writes ids, the refresh writes dates.
 *
 * Unmatchable albums — obscure or mislabeled releases — are searched again
 * by every run: MusicBrainz grows and tags get fixed, and the cost profile
 * is the date sweep's own (the client's throttle paces it, the
 * consecutive-failure stop ends a run while the provider is down). An
 * album whose clear match another album already holds is left alone: the
 * guard's answer is a no-op, and the tie is #645's person's business, not
 * a coin flip.
 */
export interface MusicReleaseGroupBackfillSummary {
  albumsScanned: number;
  /** A clear match the album now carries. */
  albumsMatched: number;
  /** No clear match, or the provider failed for it. */
  albumsFailed: number;
  /** Why the run ended before it had tried every album; absent when it did not. */
  endedReason?: MusicMetadataErrorReason;
}

export interface MusicReleaseGroupBackfillOptions {
  /**
   * The shutdown signal, the date sweep's rule (#596 review): the run
   * stops between two albums instead of holding its worker through a
   * whole sweep.
   */
  signal?: AbortSignal;
}

/**
 * The clear match among the search's answers (#642): the hit's title must
 * fold to the album's — the shared fold, so case, punctuation and accents
 * are not what decides — and its credited artists must carry the album's,
 * when the search answers them at all: a hit without credits rests on the
 * title and the query's own artist qualifier. The clear-match rule's year
 * side then breaks title ties: the same year wins, a year apart stands
 * only with nothing closer, and a tie that survives is no match.
 *
 * A hit whose first-release year is more than a year off the tracked one
 * is no match either: the album and the release group are the same
 * entity, so a wide gap is a wrong match — the books rule that lets a lone
 * hit stand over a conflicting year is for work-and-edition, two entities,
 * and has no music counterpart. The album waits for the next run.
 */
function clearReleaseGroup(
  hits: readonly MusicReleaseGroupSearchHit[],
  album: MusicUnmatchedAlbumRow,
): string | null {
  const foldedTitle = foldTitle(album.title);
  const foldedArtist = foldTitle(album.artistName);
  const scaled = hits
    .filter((hit) => foldTitle(hit.title) === foldedTitle)
    .filter(
      (hit) =>
        hit.artistNames.length === 0 ||
        hit.artistNames.some((name) => foldTitle(name) === foldedArtist),
    )
    .map((hit) => ({
      releaseGroupId: hit.releaseGroupId,
      title: foldedTitle,
      year: hit.firstReleaseYear,
    }));
  if (scaled.length === 0) {
    return null;
  }
  const clear = clearTitleYearMatch({ title: foldedTitle, year: album.year }, scaled);
  return clear.status === 'clear' ? clear.match.releaseGroupId : null;
}

export async function runMusicReleaseGroupBackfill(
  store: MusicRefreshStore,
  provider: MusicMetadataProvider,
  options: MusicReleaseGroupBackfillOptions = {},
): Promise<MusicReleaseGroupBackfillSummary> {
  const summary: MusicReleaseGroupBackfillSummary = {
    albumsScanned: 0,
    albumsMatched: 0,
    albumsFailed: 0,
  };

  const albums = await store.listAlbumsWithoutReleaseGroup();
  let endedReason: MusicMetadataErrorReason | null = null;
  let failuresInARow = 0;
  try {
    for (const album of albums) {
      // Between two albums, never inside one (#596 review's rule).
      options.signal?.throwIfAborted();
      summary.albumsScanned += 1;
      let failure: MusicMetadataErrorReason | null = null;
      try {
        const hits = await provider.searchReleaseGroups(album.artistName, album.title);
        const matched = clearReleaseGroup(hits, album);
        if (matched === null) {
          summary.albumsFailed += 1;
        } else if (await store.setAlbumReleaseGroup(album.id, matched)) {
          summary.albumsMatched += 1;
        } else {
          // Another album took the id, or this one gained one meanwhile —
          // the guard's answer is a no-op, not a match.
          summary.albumsFailed += 1;
        }
      } catch (error) {
        // One album's provider failure never aborts the sweep — the date
        // sweep's isolation pattern. Anything that isn't a provider failure
        // is a bug; fail loudly.
        if (error instanceof MusicMetadataError) {
          summary.albumsFailed += 1;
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
      // The shutdown cut the run: the albums not searched keep no id, and
      // the next run picks them up. The partial summary reports what the
      // run did reach.
      return summary;
    }
    throw error;
  }
  if (endedReason !== null) {
    // The albums left keep no id; the next run picks them up.
    summary.endedReason = endedReason;
  }
  return summary;
}