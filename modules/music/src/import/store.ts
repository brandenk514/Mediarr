import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { holdsUnsafeCharacter, schema, type MediarrDb } from '@mediarr/db';
import { matchPlacedName, type MusicFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the music import and identification need, so
 * attribution logic is testable without a live Postgres.
 */

export interface MusicArtistRow {
  id: string;
  name: string;
}

export interface MusicAlbumRow {
  id: string;
  artistId: string;
  title: string;
  /** Tracked year — the engine uses it to break title ties (editions). */
  year: number | null;
  /** Tracked release-group MBID — rejects conflicting lone title matches (#276). */
  releaseGroupId: string | null;
}

/**
 * The file slot of an imported download (#639): what the link step writes.
 * The track carries no date of its own — the album does.
 */
export interface MusicTrackFileLinkWrite {
  albumId: string;
  discNumber: number;
  /** Null when the release name carries no position: no tuple to key on. */
  trackNumber: number | null;
  /** Null when the release name carries none: a stored title is kept. */
  title: string | null;
  /** Graded from the release name (#639); null when the extension doesn't parse. */
  quality: MusicFileQuality | null;
  /** The library_files row of the placed file. */
  libraryFileId: string;
  /** The placed path inside the root folder. */
  filePath: string;
}

export interface MusicImportStore {
  /**
   * Backfills an artist's MusicBrainz id from its synced container item's
   * provider ids (issue #173), only when null — an already-matched or
   * user-confirmed id is never overwritten, and an id another artist holds
   * is left there; resolves true when THIS call wrote the id.
   */
  backfillArtistMbid(artistId: string, artistMbid: string): Promise<boolean>;
  /**
   * Corrects an artist's MusicBrainz id, whatever it is now (#714 review): only
   * a person asks for that. False when the artist is gone or another has the id.
   */
  replaceArtistMbid(artistId: string, artistMbid: string): Promise<boolean>;
  /** Set-when-null release-group backfill (issue #173); same contract. */
  backfillAlbumReleaseGroupId(albumId: string, releaseGroupId: string): Promise<boolean>;
  findArtistByMbid(artistMbid: string): Promise<MusicArtistRow | null>;
  /**
   * The artist with this exact name, or else the only one whose name reads
   * like this in a path ("AC DC" for "AC/DC", see toPlacedName).
   */
  findArtistByName(name: string): Promise<MusicArtistRow | null>;
  createArtist(row: { name: string; artistMbid: string | null }): Promise<MusicArtistRow>;
  findAlbumByReleaseGroupId(releaseGroupId: string): Promise<MusicAlbumRow | null>;
  /** All title matches under one artist, exact ones or else those that read
   *  like this in a path — the engine breaks ties by year, never guesses
   *  (editions share artist+title by design). */
  findAlbumsByTitle(artistId: string, title: string): Promise<MusicAlbumRow[]>;
  createAlbum(row: {
    artistId: string;
    title: string;
    year: number | null;
    releaseGroupId: string | null;
  }): Promise<MusicAlbumRow>;
  /**
   * Links a file an import just placed (#639). A track number forms the
   * and a row already pointing at this file is left alone, so a re-run
   * changes nothing — unless the re-download changed the row's path or
   * grade (#639 review): the same path lands on the same library_files
   * row, and the file link alone cannot tell the two imports apart.
   * Without one there is no tuple to key on: the file link is, and the
   * row is inserted once, with the same path-or-grade rule. Resolves true
   * when THIS call wrote a track row.
   */
  linkTrackFile(write: MusicTrackFileLinkWrite): Promise<boolean>;
  /**
   * Sets an album's add date when it carries none (#639): the first file
   * link dates the album — albums carry the date, the tracks the files —
   * and a later file never re-dates it. Resolves true when THIS call wrote.
   */
  setAlbumAddedDate(albumId: string, addedAt: Date): Promise<boolean>;
}

export function createMusicImportStore(db: MediarrDb): MusicImportStore {
  return {

    async backfillArtistMbid(artistId, artistMbid) {
      // Conflict check first: artist_mbid is UNIQUE, and a row that took the
      // id meanwhile must make this a no-op, not a constraint error (mirrors
      // backfillMovieTmdbId).
      const [conflict] = await db
        .select({ id: schema.musicArtists.id })
        .from(schema.musicArtists)
        .where(
          and(eq(schema.musicArtists.artistMbid, artistMbid), ne(schema.musicArtists.id, artistId)),
        )
        .limit(1);
      if (conflict !== undefined) {
        return false;
      }
      const updated = await db
        .update(schema.musicArtists)
        .set({ artistMbid })
        .where(
          and(eq(schema.musicArtists.id, artistId), isNull(schema.musicArtists.artistMbid)),
        )
        .returning({ id: schema.musicArtists.id });
      return updated.length > 0;
    },

    async replaceArtistMbid(artistId, artistMbid) {
      const { musicArtists } = schema;
      // In the statement itself, so the unique index has nothing to refuse.
      const updated = await db
        .update(musicArtists)
        .set({ artistMbid })
        .where(
          and(
            eq(musicArtists.id, artistId),
            sql`not exists (select 1 from music_artists other where other.artist_mbid = ${artistMbid} and other.id <> ${artistId})`,
          ),
        )
        .returning({ id: musicArtists.id });
      return updated.length > 0;
    },

    async backfillAlbumReleaseGroupId(albumId, releaseGroupId) {
      const updated = await db
        .update(schema.musicAlbums)
        .set({ releaseGroupId })
        .where(
          and(
            eq(schema.musicAlbums.id, albumId),
            isNull(schema.musicAlbums.releaseGroupId),
          ),
        )
        .returning({ id: schema.musicAlbums.id });
      return updated.length > 0;
    },

    async findArtistByMbid(artistMbid) {
      const [row] = await db
        .select({ id: schema.musicArtists.id, name: schema.musicArtists.name })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.artistMbid, artistMbid))
        .limit(1);
      return row ?? null;
    },

    async findArtistByName(name) {
      const [row] = await db
        .select({ id: schema.musicArtists.id, name: schema.musicArtists.name })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.name, name))
        .limit(1);
      if (row !== undefined) {
        return row;
      }
      const placed = matchPlacedName(
        await db
          .select({ id: schema.musicArtists.id, name: schema.musicArtists.name })
          .from(schema.musicArtists)
          .where(holdsUnsafeCharacter(schema.musicArtists.name)),
        name,
        (artist) => artist.name,
      );
      return placed.length === 1 ? (placed[0] ?? null) : null;
    },

    async createArtist(row) {
      const [created] = await db
        .insert(schema.musicArtists)
        .values({ name: row.name, artistMbid: row.artistMbid })
        .returning({ id: schema.musicArtists.id, name: schema.musicArtists.name });
      if (!created) {
        throw new Error('Music artist insert returned no row');
      }
      return created;
    },

    async findAlbumByReleaseGroupId(releaseGroupId) {
      const [row] = await db
        .select({
          id: schema.musicAlbums.id,
          artistId: schema.musicAlbums.artistId,
          title: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
          releaseGroupId: schema.musicAlbums.releaseGroupId,
        })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.releaseGroupId, releaseGroupId))
        .limit(1);
      return row ?? null;
    },

    async findAlbumsByTitle(artistId, title) {
      const albums = await db
        .select({
          id: schema.musicAlbums.id,
          artistId: schema.musicAlbums.artistId,
          title: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
          releaseGroupId: schema.musicAlbums.releaseGroupId,
        })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.artistId, artistId));
      return matchPlacedName(albums, title, (album) => album.title);
    },

    async createAlbum(row) {
      const [created] = await db
        .insert(schema.musicAlbums)
        .values({
          artistId: row.artistId,
          title: row.title,
          year: row.year,
          releaseGroupId: row.releaseGroupId,
        })
        .returning({
          id: schema.musicAlbums.id,
          artistId: schema.musicAlbums.artistId,
          title: schema.musicAlbums.title,
          year: schema.musicAlbums.year,
          releaseGroupId: schema.musicAlbums.releaseGroupId,
        });
      if (!created) {
        throw new Error('Music album insert returned no row');
      }
      return created;
    },

    async linkTrackFile(write) {
      // The graded JSON text as the comparison parameter; an ungraded
      // write rides as SQL NULL, so an ungraded row stays a no-op.
      const qualityParam = write.quality === null ? null : JSON.stringify(write.quality);
      if (write.trackNumber === null) {
        // No tuple to conflict on: the file link is the only key (#639),
        // and a row that holds this file already is the link — unless the
        // re-download changed its path or grade (#639 review): the same
        // path lands on the same library_files row, and the file link
        // alone cannot tell the two imports apart.
        const [existing] = await db
          .select({ id: schema.musicTracks.id })
          .from(schema.musicTracks)
          .where(eq(schema.musicTracks.libraryFileId, write.libraryFileId))
          .limit(1);
        if (existing !== undefined) {
          const refreshed = await db
            .update(schema.musicTracks)
            .set({
              quality: write.quality,
              filePath: write.filePath,
              // A title parsed from the release name refreshes the row; one
              // the name doesn't carry keeps what is stored (the books
              // store's fill-never-wipe rule).
              ...(write.title === null ? {} : { title: write.title }),
            })
            .where(
              and(
                eq(schema.musicTracks.id, existing.id),
                or(
                  sql`${schema.musicTracks.filePath} is distinct from ${write.filePath}`,
                  sql`${schema.musicTracks.quality} is distinct from ${qualityParam}`,
                ),
              ),
            )
            .returning({ id: schema.musicTracks.id });
          return refreshed.length > 0;
        }
        await db.insert(schema.musicTracks).values({
          albumId: write.albumId,
          discNumber: write.discNumber,
          trackNumber: null,
          title: write.title,
          quality: write.quality,
          libraryFileId: write.libraryFileId,
          filePath: write.filePath,
        });
        return true;
      }
      const written = await db
        .insert(schema.musicTracks)
        .values({
          albumId: write.albumId,
          discNumber: write.discNumber,
          trackNumber: write.trackNumber,
          title: write.title,
          quality: write.quality,
          libraryFileId: write.libraryFileId,
          filePath: write.filePath,
        })
        .onConflictDoUpdate({
          target: [
            schema.musicTracks.albumId,
            schema.musicTracks.discNumber,
            schema.musicTracks.trackNumber,
          ],
          set: {
            quality: write.quality,
            libraryFileId: write.libraryFileId,
            filePath: write.filePath,
            // A title parsed from the release name refreshes the row; one
            // the name doesn't carry keeps what is stored (the books
            // store's fill-never-wipe rule).
            ...(write.title === null ? {} : { title: write.title }),
          },
          // A re-run finds the row already pointing at this file — but a
          // re-download of the same path lands on the same library_files
          // row (#639 review), and the file link alone cannot tell the two
          // imports apart: the write also fires while the row's path or
          // grade differs, so the re-downloaded file's grade replaces the
          // old one.
          setWhere: or(
            sql`${schema.musicTracks.libraryFileId} is distinct from ${write.libraryFileId}`,
            sql`${schema.musicTracks.filePath} is distinct from ${write.filePath}`,
            sql`${schema.musicTracks.quality} is distinct from ${qualityParam}`,
          ),
        })
        .returning({ id: schema.musicTracks.id });
      return written.length > 0;
    },

    async setAlbumAddedDate(albumId, addedAt) {
      const updated = await db
        .update(schema.musicAlbums)
        .set({ addedAt })
        .where(and(eq(schema.musicAlbums.id, albumId), isNull(schema.musicAlbums.addedAt)))
        .returning({ id: schema.musicAlbums.id });
      return updated.length > 0;
    },
  };
}