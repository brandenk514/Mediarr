import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { createNamingFormatStore, type NamingFormatStore } from '../naming/store.js';

/** The music-naming format's key in the generic `settings` table (#41). */
export const MUSIC_NAMING_FORMAT_KEY = 'music.naming-format';

/** One tracked track, in the shape the preview renderer needs (#41). */
export interface MusicNamingPreviewRow {
  trackId: string;
  artistName: string;
  albumTitle: string;
  year: number | null;
  trackNumber: number | null;
  title: string | null;
  /** The artist's folder on disk; null until a root folder assigns one. */
  artistPath: string | null;
}

export interface MusicNamingStore extends NamingFormatStore {
  getTrackPreviewRow(trackId: string): Promise<MusicNamingPreviewRow | null>;
}

export function createMusicNamingStore(db: MediarrDb): MusicNamingStore {
  return {
    ...createNamingFormatStore(db, MUSIC_NAMING_FORMAT_KEY, 'music'),

    async getTrackPreviewRow(trackId) {
      const [row] = await db
        .select({
          trackId: schema.musicTracks.id,
          artistName: schema.musicArtists.name,
          albumTitle: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
          trackNumber: schema.musicTracks.trackNumber,
          title: schema.musicTracks.title,
          artistPath: schema.musicArtists.path,
        })
        .from(schema.musicTracks)
        .innerJoin(
          schema.musicAlbums,
          eq(schema.musicTracks.albumId, schema.musicAlbums.id),
        )
        .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
        .where(eq(schema.musicTracks.id, trackId))
        .limit(1);
      return row ?? null;
    },
  };
}
