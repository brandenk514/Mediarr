import { parsePreciseDate } from '@mediarr/shared';
import { MusicMetadataError, type MusicMetadataProvider } from './types.js';
import type { MusicRefreshStore } from './refresh-store.js';

/**
 * Music metadata refresh (#596): fills the release date the calendar
 * places albums on, for every album matched to a MusicBrainz release
 * group, so the cross-module calendar has dates to work with and existing
 * libraries fill without a manual step.
 *
 * Scope: every album with a provider id — NOT gated on monitored, unlike
 * the wanted sweep, the way the movie refresh (#36) is not. One release-
 * group lookup per album; the MusicBrainz client's throttle paces the run.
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
}

export async function runMusicMetadataRefresh(
  store: MusicRefreshStore,
  provider: MusicMetadataProvider,
): Promise<MusicMetadataRefreshSummary> {
  const summary: MusicMetadataRefreshSummary = {
    albumsScanned: 0,
    albumsRefreshed: 0,
    albumsFailed: 0,
    albumsUpdated: 0,
  };

  const albums = await store.listAlbumsWithReleaseGroup();
  for (const album of albums) {
    summary.albumsScanned += 1;
    try {
      const meta = await provider.getAlbum(album.releaseGroupId);
      if (meta === null) {
        summary.albumsFailed += 1;
        continue;
      }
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
    } catch (error) {
      // One album's provider failure never aborts the sweep — the same
      // isolation pattern as the movie refresh and library-sync jobs.
      // Anything that isn't a provider failure is a bug; fail loudly.
      if (error instanceof MusicMetadataError) {
        summary.albumsFailed += 1;
        continue;
      }
      throw error;
    }
  }

  return summary;
}