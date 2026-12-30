import { and, asc, count, desc, eq, gte, isNull, lt, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { foldTitle, matchPlacedName, type MusicFileQuality } from '@mediarr/shared';
import { articleFirst } from '../matching.js';
import { parseMusicFileQualityOrNull } from '../library/store.js';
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
 * The engine's writes ride through unchanged. The reads by file and folder are
 * new here, and so are the lookups by name: tags spell names in more ways than
 * folders do.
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

/** An album with what identification tells it by (#714 review). */
export interface MusicNamedAlbumRow {
  albumId: string;
  title: string;
  artistName: string;
  releaseGroupId: string | null;
}

/** The MusicBrainz ids an album and its artist have so far (#714 second review). */
export interface MusicAlbumIdsRow {
  artistId: string;
  artistName: string;
  artistMbid: string | null;
  releaseGroupId: string | null;
}

/** An album that files of a folder are linked to. */
export interface MusicFolderAlbumRow extends MusicNamedAlbumRow {
  /** The folder of those files, relative to the root folder. */
  folder: string;
}

/** The file a track has, as far as another one would take its place (#714 review). */
export interface MusicTrackHolderRow {
  /** Null when only the media server knows the file. */
  libraryFileId: string | null;
  title: string | null;
  quality: MusicFileQuality | null;
}

export interface MusicIdentifyStore {
  /** Runs `work` on a store whose writes are kept all together, or not at all. */
  transaction<T>(work: (store: MusicIdentifyStore) => Promise<T>): Promise<T>;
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
  /** The file at this position of the album; null when it has none that is still there. */
  fileOfTrack(position: {
    albumId: string;
    discNumber: number;
    trackNumber: number;
  }): Promise<MusicTrackHolderRow | null>;
  /**
   * The albums that files in `folder` or below it are linked to, in the root
   * folder of this file; the ones with the most files there first.
   */
  albumsUnderFolder(query: {
    libraryFileId: string;
    folder: string;
  }): Promise<MusicFolderAlbumRow[]>;
  /** The paths of the files directly in `folder`, in the root folder of this file. */
  filesInFolder(query: { libraryFileId: string; folder: string }): Promise<string[]>;
  findArtistByMbid(artistMbid: string): Promise<MusicArtistRow | null>;
  /**
   * The artist with this name: written the same, or else the only one that
   * reads like it in a path, or else the only one that reads like it at all
   * ("Guns N’ Roses" for "Guns N' Roses", "The Beatles" for "Beatles, The",
   * #714 review). An artist with another
   * MusicBrainz id than `artistMbid` is someone else.
   */
  findArtistByName(name: string, artistMbid: string | null): Promise<MusicArtistRow | null>;
  createArtist(row: { name: string; artistMbid: string | null }): Promise<MusicArtistRow>;
  backfillArtistMbid(artistId: string, artistMbid: string): Promise<boolean>;
  findAlbumByReleaseGroupId(releaseGroupId: string): Promise<MusicNamedAlbumRow | null>;
  albumIds(albumId: string): Promise<MusicAlbumIdsRow | null>;
  /** The artist's albums with this title, or else those that read like it. */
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

/** The rows whose name reads like this one; none for a name made of symbols. */
function matchFolded<T>(rows: readonly T[], name: string, nameOf: (row: T) => string): T[] {
  const folded = foldTitle(name);
  return folded === '' ? [] : rows.filter((row) => foldTitle(nameOf(row)) === folded);
}

export function createMusicIdentifyStore(db: MediarrDb): MusicIdentifyStore {
  const importStore = createMusicImportStore(db);
  const { libraryFiles, musicAlbums, musicArtists, musicTracks } = schema;
  const folderOfPath = sql<string>`coalesce(substring(${libraryFiles.path} from '^(.*)/'), '')`;

  /** The files that are still there, in or below a folder of this file's root folder. */
  function filesUnder(libraryFileId: string, folder: string) {
    return and(
      sql`${libraryFiles.rootFolderId} = (select own.root_folder_id from library_files own where own.id = ${libraryFileId})`,
      isNull(libraryFiles.goneAt),
      // '0' is the character after '/'.
      folder === ''
        ? undefined
        : and(gte(libraryFiles.path, `${folder}/`), lt(libraryFiles.path, `${folder}0`)),
    );
  }

  return {
    transaction(work) {
      // A transaction offers the queries of the database itself.
      return db.transaction((tx) => work(createMusicIdentifyStore(tx as unknown as MediarrDb)));
    },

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

    async fileOfTrack({ albumId, discNumber, trackNumber }) {
      const [row] = await db
        .select({
          libraryFileId: libraryFiles.id,
          mediaItemId: musicTracks.mediaItemId,
          title: musicTracks.title,
          quality: musicTracks.quality,
        })
        .from(musicTracks)
        .leftJoin(
          libraryFiles,
          and(eq(libraryFiles.id, musicTracks.libraryFileId), isNull(libraryFiles.goneAt)),
        )
        .where(
          and(
            eq(musicTracks.albumId, albumId),
            eq(musicTracks.discNumber, discNumber),
            eq(musicTracks.trackNumber, trackNumber),
          ),
        );
      if (row === undefined || (row.libraryFileId === null && row.mediaItemId === null)) {
        return null;
      }
      return {
        libraryFileId: row.libraryFileId,
        title: row.title,
        quality: parseMusicFileQualityOrNull(row.quality),
      };
    },

    async albumsUnderFolder({ libraryFileId, folder }) {
      return db
        .select({
          folder: folderOfPath,
          albumId: musicAlbums.id,
          title: musicAlbums.title,
          artistName: musicArtists.name,
          releaseGroupId: musicAlbums.releaseGroupId,
        })
        .from(libraryFiles)
        .innerJoin(musicTracks, eq(musicTracks.libraryFileId, libraryFiles.id))
        .innerJoin(musicAlbums, eq(musicAlbums.id, musicTracks.albumId))
        .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
        .where(filesUnder(libraryFileId, folder))
        .groupBy(folderOfPath, musicAlbums.id, musicArtists.id)
        .orderBy(desc(count()), asc(musicAlbums.id));
    },

    async filesInFolder({ libraryFileId, folder }) {
      const rows = await db
        .select({ path: libraryFiles.path })
        .from(libraryFiles)
        .where(and(filesUnder(libraryFileId, folder), sql`${folderOfPath} = ${folder}`));
      return rows.map((row) => row.path);
    },

    findArtistByMbid(artistMbid) {
      return importStore.findArtistByMbid(artistMbid);
    },
    async findArtistByName(name, artistMbid) {
      const artists = await db
        .select({ id: musicArtists.id, name: musicArtists.name })
        .from(musicArtists)
        .where(
          artistMbid === null
            ? undefined
            : or(isNull(musicArtists.artistMbid), eq(musicArtists.artistMbid, artistMbid)),
        )
        .orderBy(asc(musicArtists.createdAt), asc(musicArtists.id));
      const exact = artists.find((artist) => artist.name === name);
      if (exact !== undefined) {
        return exact;
      }
      const placed = matchPlacedName(artists, name, (artist) => artist.name);
      const alike = placed.length > 0 ? placed : matchFolded(artists, articleFirst(name), (artist) => articleFirst(artist.name));
      return alike.length === 1 ? (alike[0] ?? null) : null;
    },
    createArtist(row) {
      return importStore.createArtist(row);
    },
    backfillArtistMbid(artistId, artistMbid) {
      return importStore.backfillArtistMbid(artistId, artistMbid);
    },
    async findAlbumByReleaseGroupId(releaseGroupId) {
      const [row] = await db
        .select({
          albumId: musicAlbums.id,
          title: musicAlbums.title,
          artistName: musicArtists.name,
          releaseGroupId: musicAlbums.releaseGroupId,
        })
        .from(musicAlbums)
        .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
        .where(eq(musicAlbums.releaseGroupId, releaseGroupId))
        .orderBy(asc(musicAlbums.createdAt), asc(musicAlbums.id))
        .limit(1);
      return row ?? null;
    },
    async albumIds(albumId) {
      const [row] = await db
        .select({
          artistId: musicArtists.id,
          artistName: musicArtists.name,
          artistMbid: musicArtists.artistMbid,
          releaseGroupId: musicAlbums.releaseGroupId,
        })
        .from(musicAlbums)
        .innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
        .where(eq(musicAlbums.id, albumId));
      return row ?? null;
    },
    async findAlbumsByTitle(artistId, title) {
      const albums = await db
        .select({
          id: musicAlbums.id,
          artistId: musicAlbums.artistId,
          title: musicAlbums.title,
          year: musicAlbums.year,
          releaseGroupId: musicAlbums.releaseGroupId,
          mediaItemId: musicAlbums.mediaItemId,
        })
        .from(musicAlbums)
        .where(eq(musicAlbums.artistId, artistId));
      const placed = matchPlacedName(albums, title, (album) => album.title);
      return placed.length > 0 ? placed : matchFolded(albums, title, (album) => album.title);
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
