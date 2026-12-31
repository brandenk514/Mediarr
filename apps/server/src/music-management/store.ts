import { and, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { albumHasFile } from '@mediarr/module-music';
import {
  forgetIdentification,
  isDownloading,
  type RemovalOutcome,
  type Transaction,
} from '../management/remove.js';
import { writeMonitored } from '../management/store.js';

/**
 * Persistence surface the music-management service (issue #42) needs, so
 * the mutation logic is testable without a live Postgres — same pattern as
 * MovieAdminStore in movie-management/store.ts. Lidarr monitors at both
 * levels, so the store writes both tables; no provider-id writes exist
 * for music (MBID matching happens during import, #160).
 */
export interface MusicAdminStore {
  /** Writes the artist's monitored flag; false when no such artist exists. */
  setArtistMonitored(id: string, monitored: boolean): Promise<boolean>;
  /** Writes the album's monitored flag; false when no such album exists. */
  setAlbumMonitored(id: string, monitored: boolean): Promise<boolean>;
  /** The album's id when it exists — the grab mount's scope check (#161). */
  getAlbum(id: string): Promise<{ id: string } | null>;
}

/** Removes an album that has no files, as `removeMovie` does. The artist stays. */
export async function removeAlbum(tx: Transaction, id: string): Promise<RemovalOutcome> {
  const { musicAlbums, musicTracks } = schema;
  // The locks hold off a new grab, a new track and a file being linked until
  // this is done. What is read below is read after them.
  const [album] = await tx
    .select({ id: musicAlbums.id })
    .from(musicAlbums)
    .where(eq(musicAlbums.id, id))
    .for('update');
  if (album === undefined) return 'not_found';
  const tracks = await tx
    .select({ libraryFileId: musicTracks.libraryFileId })
    .from(musicTracks)
    .where(eq(musicTracks.albumId, id))
    .orderBy(musicTracks.id)
    .for('update');
  const [withFile] = await tx
    .select({ id: musicAlbums.id })
    .from(musicAlbums)
    .where(and(eq(musicAlbums.id, id), albumHasFile(tx)));
  if (withFile !== undefined) return 'has_file';
  if (await isDownloading(tx, ['albumId', id])) return 'download_running';
  await forgetIdentification(
    tx,
    tracks.map(({ libraryFileId }) => libraryFileId),
  );
  await tx.delete(musicAlbums).where(eq(musicAlbums.id, id));
  return 'removed';
}

export function createMusicManagementStore(db: MediarrDb): MusicAdminStore {
  return {
    setArtistMonitored: (id, monitored) => writeMonitored(db, schema.musicArtists, id, monitored),

    setAlbumMonitored: (id, monitored) => writeMonitored(db, schema.musicAlbums, id, monitored),

    async getAlbum(id) {
      const [row] = await db
        .select({ id: schema.musicAlbums.id })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.id, id))
        .limit(1);
      return row ?? null;
    },
  };
}
