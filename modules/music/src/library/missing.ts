import { and, eq, exists, isNull, not, notExists, or, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { trackHasFile } from './has-file.js';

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
 * container without track items is missing too; #161). "Without a file" is
 * the track's has-file rule (#638) inverted, so a track whose library file
 * the scanner marked gone counts as without one (#639 review): a deleted
 * album is wanted again, and a file that comes back clears the mark itself.
 * Exported without the sweep's search cooldown so the statistics overview
 * (#261) counts with it. The db builds the track-level EXISTS subqueries
 * the rule needs.
 */
export function missingAlbums(db: MediarrDb): SQL {
  // and() is typed undefined-only-when-empty; every condition is a literal.
  return and(trackedAlbums(), albumLacksFiles(db)) as SQL;
}

/** The same rule for an album that nobody monitors, which can be asked for by hand (#595). */
export function albumLacksFiles(db: MediarrDb): SQL {
  const albums = schema.musicAlbums;
  const tracks = schema.musicTracks;
  return and(
    isNull(albums.mediaItemId),
    or(
      notExists(
        db.select({ trackId: tracks.id }).from(tracks).where(eq(tracks.albumId, albums.id)),
      ),
      exists(
        db
          .select({ trackId: tracks.id })
          .from(tracks)
          .where(and(eq(tracks.albumId, albums.id), not(trackHasFile()))),
      ),
    ),
  ) as SQL;
}
