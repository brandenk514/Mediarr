import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import {
  createMusicImportStore,
  type MusicAlbumRow,
  type MusicArtistRow,
  type MusicTrackFileLinkWrite,
} from './store.js';

/**
 * The persistence surface music identification needs (M25, issue #642) on
 * top of the import engine's (#160): the track rows that have this file —
 * including the ones a media-server sync wrote by path — composed from the
 * import store, so every rule is testable without a live Postgres, the way
 * BookIdentifyStore (#643) and TvIdentifyStore are.
 *
 * The engine's methods ride through unchanged; only the two file-facing
 * reads and the adopt write are new here.
 */

/** A track row that has this file, by link or by path (#642 step 1). */
export interface MusicTrackFileRow {
  id: string;
  albumId: string;
  /** The library file the row is linked to; null for a sync-written row. */
  libraryFileId: string | null;
  /** The row's file path — the convention the row was written with. */
  filePath: string | null;
}

export interface MusicIdentifyStore {
  /**
   * Every track row that has this file: the ones already linked to it, and
   * the unlinked ones whose path matches (#642 step 1 — a sync wrote the
   * row by path before the scan saw the file). File-linked rows come
   * first, then path matches, so the pick is deterministic.
   */
  tracksOfFile(query: {
    libraryFileId: string;
    absolutePath: string;
  }): Promise<MusicTrackFileRow[]>;
  /**
   * Gives a track its file link (#642 step 1): the sync's row takes the
   * library file. The album, the tuple and the media-item link stay — the
   * sync's attribution outranks a guess (the books rule, #643). Resolves
   * true when THIS call wrote the link; a row that gained one meanwhile is
   * someone else's answer, and this is a no-op.
   */
  adoptTrackFile(write: { trackId: string; libraryFileId: string }): Promise<boolean>;
  findArtistByMbid(artistMbid: string): Promise<MusicArtistRow | null>;
  findArtistByName(name: string): Promise<MusicArtistRow | null>;
  createArtist(row: { name: string; artistMbid: string | null }): Promise<MusicArtistRow>;
  backfillArtistMbid(artistId: string, artistMbid: string): Promise<boolean>;
  findAlbumByReleaseGroupId(releaseGroupId: string): Promise<MusicAlbumRow | null>;
  findAlbumsByTitle(artistId: string, title: string): Promise<MusicAlbumRow[]>;
  createAlbum(row: {
    artistId: string;
    title: string;
    year: number | null;
    releaseGroupId: string | null;
  }): Promise<MusicAlbumRow>;
  backfillAlbumReleaseGroupId(albumId: string, releaseGroupId: string): Promise<boolean>;
  linkTrackFile(write: MusicTrackFileLinkWrite): Promise<boolean>;
  setAlbumAddedDate(albumId: string, addedAt: Date): Promise<boolean>;
}

export function createMusicIdentifyStore(db: MediarrDb): MusicIdentifyStore {
  const importStore = createMusicImportStore(db);
  return {
    async tracksOfFile({ libraryFileId, absolutePath }) {
      const rows = await db
        .select({
          id: schema.musicTracks.id,
          albumId: schema.musicTracks.albumId,
          libraryFileId: schema.musicTracks.libraryFileId,
          filePath: schema.musicTracks.filePath,
        })
        .from(schema.musicTracks)
        .where(
          or(
            eq(schema.musicTracks.libraryFileId, libraryFileId),
            and(
              isNull(schema.musicTracks.libraryFileId),
              eq(schema.musicTracks.filePath, absolutePath),
            ),
          ),
        )
        // The file's own linked rows first, then the path matches.
        .orderBy(sql`${schema.musicTracks.libraryFileId} is null`, asc(schema.musicTracks.id))
        .limit(2);
      return rows;
    },

    async adoptTrackFile({ trackId, libraryFileId }) {
      // The WHERE is the guard (#642 step 1): a row that gained a link
      // meanwhile is someone else's answer, and this is a no-op.
      const updated = await db
        .update(schema.musicTracks)
        .set({ libraryFileId })
        .where(and(eq(schema.musicTracks.id, trackId), isNull(schema.musicTracks.libraryFileId)))
        .returning({ id: schema.musicTracks.id });
      return updated.length > 0;
    },

    findArtistByMbid(artistMbid) {
      return importStore.findArtistByMbid(artistMbid);
    },
    findArtistByName(name) {
      return importStore.findArtistByName(name);
    },
    createArtist(row) {
      return importStore.createArtist(row);
    },
    backfillArtistMbid(artistId, artistMbid) {
      return importStore.backfillArtistMbid(artistId, artistMbid);
    },
    findAlbumByReleaseGroupId(releaseGroupId) {
      return importStore.findAlbumByReleaseGroupId(releaseGroupId);
    },
    findAlbumsByTitle(artistId, title) {
      return importStore.findAlbumsByTitle(artistId, title);
    },
    createAlbum(row) {
      return importStore.createAlbum(row);
    },
    backfillAlbumReleaseGroupId(albumId, releaseGroupId) {
      return importStore.backfillAlbumReleaseGroupId(albumId, releaseGroupId);
    },
    linkTrackFile(write) {
      return importStore.linkTrackFile(write);
    },
    setAlbumAddedDate(albumId, addedAt) {
      return importStore.setAlbumAddedDate(albumId, addedAt);
    },
  };
}