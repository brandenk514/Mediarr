import { and, inArray, isNull, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * Clears the file state of module rows whose synced media-server items
 * vanished from a library that still exists (#277). Every media-item link is
 * an FK with `on delete set null`, so the link itself clears when the item
 * row goes away — but
 * file_path, added_at and quality are ordinary columns that would stay
 * stale, and
 * every "missing" predicate (the wanted sweeps, the missing views, the
 * calendar, the re-grab shield) treats a row as present while either file
 * slot is filled. A stale added_at would also keep dating a row that is
 * linked to nothing anymore. Without this, a pruned item leaves its row
 * permanently "present" and the auto-searches have nothing to do.
 *
 * Not for removing a whole library or media server: that says nothing about
 * the files on disk, so those rows stay owned instead of becoming wanted and
 * being downloaded again. They only lose the date: clearModuleAddedDates.
 *
 * Callers must run this BEFORE deleting the items: once the item rows are
 * gone the FK has already nulled the links, and the referencing module
 * rows can no longer be found by item id.
 *
 * Covers every table carrying a media-item link: movies, tv_episodes and
 * book_editions clear file_path + added_at + quality; music_tracks clears
 * file_path + quality (tracks carry no date of their own — the album
 * does); music_albums clears added_at + quality (album files live on the
 * tracks); music_artists has no file-state columns and needs no clearing.
 *
 * A row an import linked keeps its file state (#639): the pruned item says
 * nothing about a file the library recorded — the row's library_file_id
 * still points at its file, and only the media-item link clears, which the
 * FK does on its own. The file-state clears below skip those rows.
 */

/** Keeps single statements well under the Postgres parameter limit. */
const BATCH_SIZE = 500;

function chunk<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    batches.push(items.slice(i, i + size));
  }
  return batches;
}

export async function clearModuleFileState(
  db: MediarrDb,
  mediaItemIds: string[],
): Promise<void> {
  for (const batch of chunk(mediaItemIds, BATCH_SIZE)) {
    await db
      .update(schema.movies)
      .set({ filePath: null, addedAt: null, quality: null })
      .where(and(inArray(schema.movies.mediaItemId, batch), isNull(schema.movies.libraryFileId)));
    await db
      .update(schema.tvEpisodes)
      .set({ filePath: null, addedAt: null, quality: null })
      .where(and(inArray(schema.tvEpisodes.mediaItemId, batch), isNull(schema.tvEpisodes.libraryFileId)));
    // Tracks carry no added_at of their own — the album does (#638).
    await db
      .update(schema.musicTracks)
      .set({ filePath: null, quality: null })
      .where(and(inArray(schema.musicTracks.mediaItemId, batch), isNull(schema.musicTracks.libraryFileId)));
    await db
      .update(schema.bookEditions)
      .set({ filePath: null, addedAt: null, quality: null })
      .where(and(inArray(schema.bookEditions.mediaItemId, batch), isNull(schema.bookEditions.libraryFileId)));
    // Albums carry no library_file_id of their own — their files live on
    // the tracks, which the guard above keeps.
    await db
      .update(schema.musicAlbums)
      .set({ addedAt: null, quality: null })
      .where(inArray(schema.musicAlbums.mediaItemId, batch));
  }
}

/**
 * Clears the add date of the module rows linked to the media items that match
 * `items`, for when a whole library or media server is removed (#638). The
 * date belongs to the link: without it the rows count from their created_at,
 * and a row without a file would otherwise stay on Home. The rows keep their
 * file state, see above.
 *
 * Like clearModuleFileState, this must run BEFORE the items are deleted.
 */
export async function clearModuleAddedDates(db: MediarrDb, items: SQL): Promise<void> {
  const doomed = db.select({ id: schema.mediaItems.id }).from(schema.mediaItems).where(items);
  for (const table of [
    schema.movies,
    schema.tvEpisodes,
    schema.bookEditions,
    schema.musicAlbums,
  ]) {
    await db.update(table).set({ addedAt: null }).where(inArray(table.mediaItemId, doomed));
  }
}
