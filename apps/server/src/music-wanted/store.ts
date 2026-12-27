import { and, asc, eq, exists, inArray, isNull, notExists, or, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { dueForSearch, longestWaitingFirst } from '../wanted-search/queue.js';

/**
 * The tracked-album population (#510): albums of monitored artists, the
 * album itself monitored (#297's scope) — the base the have/missing counts
 * run over. Exported as a condition builder so the statistics overview
 * (#261) counts with the sweep's rule instead of a copy that can drift.
 */
export function trackedAlbums(): SQL {
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(
    eq(schema.musicArtists.monitored, true),
    eq(schema.musicAlbums.monitored, true),
  ) as SQL;
}

/**
 * The missing-album rule the sweep uses (#510's music rule): tracked, not
 * matched to a synced media-server item — #26's posture: media-item-linked
 * rows are managed by the sync/attribution flow, never auto-searched — and
 * carrying at least one track without a file, or no tracks at all (a synced
 * container without track items is missing too; #161). Exported without the
 * sweep's search cooldown so the statistics overview (#261) counts with it.
 * The db builds the track-level EXISTS subqueries the rule needs.
 */
export function missingAlbums(db: MediarrDb): SQL {
  const albums = schema.musicAlbums;
  const tracks = schema.musicTracks;
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(
    trackedAlbums(),
    isNull(albums.mediaItemId),
    or(
      notExists(
        db.select({ trackId: tracks.id }).from(tracks).where(eq(tracks.albumId, albums.id)),
      ),
      exists(
        db
          .select({ trackId: tracks.id })
          .from(tracks)
          .where(and(eq(tracks.albumId, albums.id), isNull(tracks.filePath))),
      ),
    ),
  ) as SQL;
}

/**
 * Persistence surface for the wanted-album sweep (#161): which albums are
 * incomplete and when the sweep last looked at each. Mirrors the
 * wanted-movie store (#145) — but music's library is hierarchical and its
 * files live on the tracks, so "missing" is a track-level check the store
 * answers with EXISTS subqueries. Never-searched albums sort first
 * (coalesced to -infinity), then least-recently-searched, then oldest
 * tracked — the same backlog-rotation posture as the other sweeps.
 */
export interface MusicWantedRow {
  albumId: string;
  albumTitle: string;
  artistName: string;
  /** The artist's assigned profile; null → the module's default (#41). */
  artistQualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface MusicWantedStore {
  /**
   * Incomplete albums eligible for a search: monitored (artist AND album,
   * like TV's series and episode, #297), not matched to a
   * synced media-server item — the same missing definition the movie
   * sweep uses (#26's posture: media-item-linked rows are managed by the
   * sync/attribution flow, never auto-searched) — and carrying at least
   * one track without a file, or no tracks at all (a synced container
   * without track items is missing too). Album rows arrive with their
   * tracks when import and sync create them together, and file-less when
   * the MCP add flow seeds them (#219), so a file-less track — or a
   * track-less album — IS the missing state; a complete album is never
   * re-searched —
   * below-cutoff upgrades stay manual, like #145. Not searched within
   * the cooldown; never-searched albums sort first, so a backlog of
   * unmatchable releases can't starve the queue.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<MusicWantedRow[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(albumIds: string[], at: Date): Promise<void>;
}

export function createMusicWantedStore(db: MediarrDb): MusicWantedStore {
  const albums = schema.musicAlbums;
  const artists = schema.musicArtists;

  return {
    async listWanted(cooldownBefore, limit, excludeIds) {
      return db
        .select({
          albumId: albums.id,
          albumTitle: albums.title,
          artistName: artists.name,
          artistQualityProfileId: artists.qualityProfileId,
          lastWantedSearchAt: albums.lastWantedSearchAt,
        })
        .from(albums)
        .innerJoin(artists, eq(albums.artistId, artists.id))
        .where(
          and(
            missingAlbums(db),
            dueForSearch(albums, cooldownBefore, excludeIds),
          ),
        )
        .orderBy(longestWaitingFirst(albums), asc(albums.createdAt))
        .limit(limit);
    },

    async markSearched(albumIds, at) {
      if (albumIds.length === 0) {
        return;
      }
      await db
        .update(albums)
        .set({ lastWantedSearchAt: at })
        .where(inArray(albums.id, albumIds));
    },
  };
}