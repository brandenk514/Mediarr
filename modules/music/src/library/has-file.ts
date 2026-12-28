import { and, eq, exists, isNotNull, or, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The has-file rule (issue #638) for music, at the two levels its library
 * has: a TRACK has a file when its file_path or its media_item_id is set,
 * and an ALBUM has a file when it is matched to a synced media-server item
 * itself or any of its tracks has one — album files live on the tracks,
 * so the album carries no file columns of its own. The re-grab shield and
 * the missing-album posture checks are different rules (#26) and stay
 * theirs; this pair is the one "in the library" condition the Home rows,
 * the statistics and the grabs surface mean by it.
 *
 * Only the SQL form exists here for now: nothing fetches music rows and
 * asks the question in JS yet. When one does, add the JS form and pin it
 * next to these in has-file.test.ts, the way the released rule (#519)
 * pins both of its forms.
 */

/** The has-file rule as a SQL condition over music_tracks (#638). */
export function trackHasFile(): SQL {
  const tracks = schema.musicTracks;
  return or(isNotNull(tracks.filePath), isNotNull(tracks.mediaItemId)) as SQL;
}

/**
 * The album-level has-file rule as a SQL condition over music_albums
 * (#638): the album's own item link, or an EXISTS over its tracks' files.
 * The db builds the subquery — the same shape the wanted store's
 * missingAlbums uses.
 */
export function albumHasFile(db: MediarrDb): SQL {
  const albums = schema.musicAlbums;
  const tracks = schema.musicTracks;
  return or(
    isNotNull(albums.mediaItemId),
    exists(
      db
        .select({ trackId: tracks.id })
        .from(tracks)
        .where(and(eq(tracks.albumId, albums.id), trackHasFile())),
    ),
  ) as SQL;
}