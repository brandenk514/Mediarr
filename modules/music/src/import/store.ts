import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { holdsUnsafeCharacter, moveTitleProgress, schema, type MediarrDb } from '@mediarr/db';
import { matchPlacedName, type MusicFileQuality } from '@mediarr/shared';

/**
 * Minimal persistence surface the music import engine (issue #160) needs,
 * so attribution logic is testable without a live Postgres — same pattern
 * as MovieImportStore in the movies module and TvImportStore in TV.
 */

/** A synced audio item (media_items joined to a 'music' media library). */
export interface MusicImportItemRow {
  id: string;
  title: string;
  /** Server-reported album/track year; null when the server has none. */
  year: number | null;
  /** Walker details (issue #86 contract); `details` is jsonb, so unknown. */
  details: Record<string, unknown> | null;
  /** The folders of the item's library; absent when the server names none. */
  libraryRoots?: readonly string[] | undefined;
}

/**
 * A synced artist/album container item (issue #172). The walkers sync
 * every item under a library, so Jellyfin's musicartist/musicalbum rows
 * arrive here with their folder path (and their provider ids) — the
 * engine links tracked rows to them by path prefix instead of titles.
 */
export interface MusicContainerItemRow {
  id: string;
  contentType: 'musicartist' | 'musicalbum';
  /** The item's add date (#638); null when the server reports none. */
  addedAt: Date | null;
  /** Walker-reported folder path; null when the server reports none. */
  filePath: string | null;
  /**
   * Walker-reported provider ids (issue #173's backfill source — real
   * libraries carry the MusicBrainz ids HERE, never on the audio items);
   * null when the item reports none.
   */
  providerIds: Record<string, unknown> | null;
}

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
  /** The synced container the album is linked to (#172); null when unlinked. */
  mediaItemId: string | null;
}

export interface MusicTrackWrite {
  albumId: string;
  discNumber: number;
  trackNumber: number;
  title: string;
  /** Milliseconds from the walker's runTicks; null when absent. */
  durationMs: number | null;
  /** Graded file quality (issue #41); null when the extension doesn't parse. */
  quality: MusicFileQuality | null;
  mediaItemId: string;
  filePath: string;
}

/**
 * The file slot of an imported download (#639): what the link step writes
 * when a placed file resolves to a tracked album. mediaItemId stays the
 * sync engine's; the track carries no date of its own — the album does.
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

/** A track an import or identification linked to a library file (#714 review). */
export interface MusicLinkedTrackRow {
  trackId: string;
  artist: MusicArtistRow;
  album: MusicAlbumRow;
}

/** What the sync knows about the file of a linked track. */
export interface MusicTrackItemWrite {
  trackId: string;
  discNumber: number;
  /** Null when neither the server nor the path gives one. */
  trackNumber: number | null;
  title: string;
  durationMs: number | null;
  mediaItemId: string;
}

export interface MusicImportStore {
  /** Every audio item under libraries mapped to the 'music' module. */
  listMusicAudioItems(): Promise<MusicImportItemRow[]>;
  /**
   * Every artist/album container item under the same libraries (issue
   * #172) — the artwork/media-item link targets the import engine reads,
   * and the MBID backfill (#173) reads their provider ids from.
   */
  listMusicContainerItems(): Promise<MusicContainerItemRow[]>;
  /**
   * Links an artist to its synced media-server item, only when unlinked
   * (set-when-null); resolves true when THIS call wrote the link.
   */
  linkArtistMediaItem(artistId: string, mediaItemId: string): Promise<boolean>;
  /**
   * Set-when-null album link; resolves true when THIS call wrote it. The
   * item's add date rides the link (#638) — albums carry no file columns,
   * the date is the only add fact they hold. An album already linked to this
   * item takes its current date: the server can report one later, or change
   * it.
   */
  linkAlbumMediaItem(albumId: string, mediaItemId: string, addedAt: Date | null): Promise<boolean>;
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
   * The linked tracks whose files the media server knows by these paths, by
   * path (#714 review). The server can see the same folders under another
   * mount, so a path that ends like a library file's does as well. A path that
   * fits several tracks fits none.
   */
  findLinkedTracks(paths: readonly string[]): Promise<Map<string, MusicLinkedTrackRow>>;
  /**
   * Gives a linked track its media-server item, title and length. A track on
   * no position takes the server's when that is free. Resolves the position.
   */
  linkTrackItem(
    write: MusicTrackItemWrite,
  ): Promise<{ discNumber: number; trackNumber: number | null }>;
  /** Insert-or-update by (albumId, discNumber, trackNumber); re-imports
   *  refresh the file link instead of duplicating rows. */
  upsertTrack(write: MusicTrackWrite): Promise<void>;
  /**
   * Links a file an import just placed (#639). A track number forms the
   * tuple like upsertTrack — but for the file, never touching mediaItemId,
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
  /**
   * Deletes the stale track rows of one media item (#293): rows linked to
   * the item whose (album, disc, track) tuple no longer matches the item's
   * current attribution. A moved or renumbered track upserts under its new
   * tuple and would leave its old row behind — one file owns one row. A
   * row an import linked (#639) is never deleted: it owns its file.
   * Returns the album of each deleted row, one entry per row.
   */
  deleteStaleTracksForItem(
    mediaItemId: string,
    albumId: string,
    discNumber: number,
    trackNumber: number | null,
  ): Promise<string[]>;
  /**
   * Deletes an album that has no track rows left (#293); true when it was
   * deleted. The engine only calls this for albums whose stale tracks it
   * just removed: an empty album reads as missing to the wanted sweep. What
   * users played and marked (#607) goes to the album its tracks moved to.
   */
  deleteAlbumIfEmpty(albumId: string, movedToAlbumId: string): Promise<boolean>;
}

const PATH_BATCH_SIZE = 500;

/**
 * What a path can be relative to a root folder, the longest first. Never the
 * bare file name: "01 - Intro.flac" is in many folders.
 */
function relativeEnds(path: string): string[] {
  const parts = path.split('/').filter((part) => part !== '');
  return parts.slice(0, -1).map((_, index) => parts.slice(index).join('/'));
}

function groupBy<K, T>(rows: readonly T[], keyOf: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return groups;
}

export function createMusicImportStore(db: MediarrDb): MusicImportStore {
  return {
    async listMusicAudioItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          title: schema.mediaItems.title,
          year: schema.mediaItems.year,
          details: schema.mediaItems.details,
          libraryPath: schema.mediaLibraries.path,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'music'),
          ),
        )
        .where(eq(schema.mediaItems.contentType, 'audio'));
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        year: row.year,
        details: (row.details ?? null) as Record<string, unknown> | null,
        // The sync joins a library's folders with "|".
        libraryRoots: row.libraryPath?.split('|').filter((root) => root !== ''),
      }));
    },

    async listMusicContainerItems() {
      const rows = await db
        .select({
          id: schema.mediaItems.id,
          contentType: schema.mediaItems.contentType,
          addedAt: schema.mediaItems.addedAt,
          details: schema.mediaItems.details,
        })
        .from(schema.mediaItems)
        .innerJoin(
          schema.mediaLibraries,
          and(
            eq(schema.mediaItems.mediaLibraryId, schema.mediaLibraries.id),
            eq(schema.mediaLibraries.moduleId, 'music'),
          ),
        )
        // The inArray filter guarantees the value set; drizzle still types
        // contentType as the raw column type.
        .where(inArray(schema.mediaItems.contentType, ['musicartist', 'musicalbum']));
      return rows.map((row) => {
        const details = (row.details ?? null) as Record<string, unknown> | null;
        const rawPath = details === null ? null : details.filePath;
        const rawIds = details === null ? null : details.providerIds;
        return {
          id: row.id,
          contentType: row.contentType as 'musicartist' | 'musicalbum',
          addedAt: row.addedAt,
          filePath: typeof rawPath === 'string' && rawPath.length > 0 ? rawPath : null,
          providerIds:
            typeof rawIds === 'object' && rawIds !== null
              ? (rawIds as Record<string, unknown>)
              : null,
        };
      });
    },

    async linkArtistMediaItem(artistId, mediaItemId) {
      const updated = await db
        .update(schema.musicArtists)
        .set({ mediaItemId })
        .where(
          and(eq(schema.musicArtists.id, artistId), isNull(schema.musicArtists.mediaItemId)),
        )
        .returning({ id: schema.musicArtists.id });
      return updated.length > 0;
    },

    async linkAlbumMediaItem(albumId, mediaItemId, addedAt) {
      const updated = await db
        .update(schema.musicAlbums)
        // The link and its add date are the item's current facts — they
        // always ride together (#638).
        .set({ mediaItemId, addedAt })
        .where(and(eq(schema.musicAlbums.id, albumId), isNull(schema.musicAlbums.mediaItemId)))
        .returning({ id: schema.musicAlbums.id });
      if (updated.length > 0) return true;
      const current = sql.param(addedAt, schema.musicAlbums.addedAt);
      await db
        .update(schema.musicAlbums)
        .set({ addedAt })
        .where(
          and(
            eq(schema.musicAlbums.id, albumId),
            eq(schema.musicAlbums.mediaItemId, mediaItemId),
            sql`${schema.musicAlbums.addedAt} is distinct from ${current}`,
          ),
        );
      return false;
    },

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
          mediaItemId: schema.musicAlbums.mediaItemId,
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
          mediaItemId: schema.musicAlbums.mediaItemId,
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
          mediaItemId: schema.musicAlbums.mediaItemId,
        });
      if (!created) {
        throw new Error('Music album insert returned no row');
      }
      return created;
    },

    async findLinkedTracks(paths) {
      const { libraryFiles, musicAlbums, musicArtists, musicTracks } = schema;
      const found = new Map<string, MusicLinkedTrackRow>();
      for (let i = 0; i < paths.length; i += PATH_BATCH_SIZE) {
        const batch = paths.slice(i, i + PATH_BATCH_SIZE);
        const ends = [...new Set(batch.flatMap(relativeEnds))];
        const rows = await db
          .select({
            trackId: musicTracks.id,
            filePath: musicTracks.filePath,
            libraryPath: libraryFiles.path,
            artist: { id: musicArtists.id, name: musicArtists.name },
            album: {
              id: musicAlbums.id,
              artistId: musicAlbums.artistId,
              title: musicAlbums.title,
              year: musicAlbums.year,
              releaseGroupId: musicAlbums.releaseGroupId,
              mediaItemId: musicAlbums.mediaItemId,
            },
          })
          .from(musicTracks)
          .innerJoin(
            libraryFiles,
            and(eq(libraryFiles.id, musicTracks.libraryFileId), isNull(libraryFiles.goneAt)),
          )
          .innerJoin(musicAlbums, eq(musicAlbums.id, musicTracks.albumId))
          .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
          .where(
            or(
              inArray(musicTracks.filePath, batch),
              ends.length === 0 ? undefined : inArray(libraryFiles.path, ends),
            ),
          );
        const byFilePath = groupBy(rows, (row) => row.filePath);
        const byLibraryPath = groupBy(rows, (row) => row.libraryPath);
        for (const path of batch) {
          const end = relativeEnds(path).find((candidate) => byLibraryPath.has(candidate));
          const matches =
            byFilePath.get(path) ?? (end === undefined ? [] : (byLibraryPath.get(end) ?? []));
          const [only, ...others] = matches;
          if (only !== undefined && others.length === 0) {
            found.set(path, { trackId: only.trackId, artist: only.artist, album: only.album });
          }
        }
      }
      return found;
    },

    async linkTrackItem({ trackId, discNumber, trackNumber, title, durationMs, mediaItemId }) {
      const { musicTracks } = schema;
      if (trackNumber !== null) {
        await db
          .update(musicTracks)
          .set({ discNumber, trackNumber })
          .where(
            and(
              eq(musicTracks.id, trackId),
              isNull(musicTracks.trackNumber),
              sql`not exists (
                select 1 from music_tracks other
                where other.album_id = ${musicTracks.albumId}
                  and other.disc_number = ${discNumber} and other.track_number = ${trackNumber}
              )`,
            ),
          );
      }
      const [row] = await db
        .update(musicTracks)
        .set({ title, durationMs, mediaItemId })
        .where(eq(musicTracks.id, trackId))
        .returning({
          discNumber: musicTracks.discNumber,
          trackNumber: musicTracks.trackNumber,
        });
      return row ?? { discNumber, trackNumber };
    },

    async upsertTrack(write) {
      await db
        .insert(schema.musicTracks)
        .values({
          albumId: write.albumId,
          discNumber: write.discNumber,
          trackNumber: write.trackNumber,
          title: write.title,
          durationMs: write.durationMs,
          quality: write.quality,
          mediaItemId: write.mediaItemId,
          filePath: write.filePath,
        })
        .onConflictDoUpdate({
          // trackNumber is engine-guarded non-null, so the unique index
          // always forms a conflict target on re-imports.
          target: [
            schema.musicTracks.albumId,
            schema.musicTracks.discNumber,
            schema.musicTracks.trackNumber,
          ],
          set: {
            title: write.title,
            durationMs: write.durationMs,
            quality: write.quality,
            mediaItemId: write.mediaItemId,
            filePath: write.filePath,
          },
          // A row an import linked (#639): the sync refreshes the file slot
          // only while the row carries no library file — the linked row's
          // path and grade belong to the file. The statement below moves
          // the media-server link of a linked row and nothing else.
          setWhere: isNull(schema.musicTracks.libraryFileId),
        });
      // The sync still owns the media-server link of a linked row (#639
      // review); the file's path and grade stay the import's. Tracks carry
      // no date of their own (#638).
      await db
        .update(schema.musicTracks)
        .set({
          title: write.title,
          durationMs: write.durationMs,
          mediaItemId: write.mediaItemId,
        })
        .where(
          and(
            eq(schema.musicTracks.albumId, write.albumId),
            eq(schema.musicTracks.discNumber, write.discNumber),
            eq(schema.musicTracks.trackNumber, write.trackNumber),
            isNotNull(schema.musicTracks.libraryFileId),
          ),
        );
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

    async deleteStaleTracksForItem(mediaItemId, albumId, discNumber, trackNumber) {
      const deleted = await db
        .delete(schema.musicTracks)
        .where(
          and(
            eq(schema.musicTracks.mediaItemId, mediaItemId),
            // A row an import linked owns its file (#639): the sync never
            // deletes it — a renumbered track upserts under its new tuple
            // and leaves its old row behind, but a linked row's file is
            // recorded, and deleting the row would undo the import.
            isNull(schema.musicTracks.libraryFileId),
            or(
              ne(schema.musicTracks.albumId, albumId),
              ne(schema.musicTracks.discNumber, discNumber),
              // track_number is nullable — = / <> would silently skip the
              // nulls instead of treating them as mismatches.
              sql`${schema.musicTracks.trackNumber} IS DISTINCT FROM ${trackNumber}`,
            ),
          ),
        )
        .returning({ albumId: schema.musicTracks.albumId });
      return deleted.map((row) => row.albumId);
    },

    deleteAlbumIfEmpty(albumId, movedToAlbumId) {
      const { musicAlbums, musicTracks } = schema;
      return db.transaction(async (tx) => {
        // Holds off a new track until this is done.
        await tx
          .select({ id: musicAlbums.id })
          .from(musicAlbums)
          .where(inArray(musicAlbums.id, [albumId, movedToAlbumId]))
          .orderBy(asc(musicAlbums.id))
          .for('update');
        const [track] = await tx
          .select({ id: musicTracks.id })
          .from(musicTracks)
          .where(eq(musicTracks.albumId, albumId))
          .limit(1);
        if (track !== undefined) return false;
        await moveTitleProgress(tx, 'album', albumId, movedToAlbumId);
        const deleted = await tx
          .delete(musicAlbums)
          .where(eq(musicAlbums.id, albumId))
          .returning({ id: musicAlbums.id });
        return deleted.length > 0;
      });
    },
  };
}