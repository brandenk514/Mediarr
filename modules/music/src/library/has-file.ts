import { and, eq, exists, isNotNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The has-file rule (issue #638) for music, at the two levels its library
 * has: a TRACK has a file when its media_item_id is set, or when its
 * file_path is set and the library file it links to is not marked gone,
 * and an ALBUM has a file when it is matched to a synced media-server item
 * itself or any of its tracks has one — album files live on the tracks,
 * so the album carries no file columns of its own. The re-grab shield and
 * the missing-album posture checks are different rules (#26) and stay
 * theirs; this pair is the one "in the library" condition the Home rows,
 * the statistics and the grabs surface mean by it.
 *
 * A library file the scanner has marked gone (#637 — a second scan missed
 * it) is no file (#639 review): the track still carries its path, but the
 * file is not on the disk. A media-server item is the exception, and a
 * file that comes back clears the mark itself.
 *
 * Only the SQL form exists here for now: nothing fetches music rows and
 * asks the question in JS yet. When one does, add the JS form and pin it
 * next to these in has-file.test.ts, the way the released rule (#519)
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

/** The has-file rule as a SQL condition over music_tracks (#638). */
export function trackHasFile(): SQL {
  const tracks = schema.musicTracks;
  return or(
    isNotNull(tracks.mediaItemId),
    and(
      isNotNull(tracks.filePath),
      sql`not (${libraryFileGone(tracks.libraryFileId)})`,
    ),
  ) as SQL;
}

/**
 * Whether a player of Mediarr can open the track (#613): only a file that a
 * scan found and that is still there, as the playback store asks for. That is
 * less than having a file, which an item of a media server is enough for.
 */
export function trackCanPlay(): SQL<boolean> {
  const { libraryFileId } = schema.musicTracks;
  return sql<boolean>`exists (select 1 from library_files lf where lf.id = ${libraryFileId} and lf.gone_at is null)`;
}

/**
 * The album-level has-file rule as a SQL condition over music_albums
 * (#638): the album's own item link, or an EXISTS over its tracks' files.
 * The db builds the subquery — the same shape the wanted store's
 * missingAlbums uses.
 */
export function albumHasFile(db: Pick<MediarrDb, 'select'>): SQL {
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