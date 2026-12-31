import { and, asc, count, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  artistAlbumCover,
  artworkVersion,
  containsText,
  onPage,
  schema,
  type MediarrDb,
} from '@mediarr/db';
import {
  MUSIC_FILE_QUALITY,
  MUSIC_QUALITY,
  artistArtworkUrl,
  artworkUrl,
  mediaItemArtworkPath,
  type ListQuery,
  type MusicAlbumDto,
  type MusicAlbumListItemDto,
  type MusicAlbumTrackDto,
  type MusicArtistDto,
  type MusicFileQuality,
  type MusicLibraryAlbumDto,
  type MusicLibraryArtistDto,
  type MusicQuality,
  type MusicTrackDto,
  type MusicWantedTrackDto,
} from '@mediarr/shared';
import { trackCanPlay, trackHasFile } from './has-file.js';
import { missingAlbums } from './missing.js';

/**
 * Persistence + serialization surface the music module's reads need — the
 * wanted list (issue #41) and the library grid/detail views (issue #42),
 * the music counterpart of the movies library store (#36–#38). `quality`
 * and the profile allow-lists are raw jsonb (@mediarr/db doesn't depend on
 * @mediarr/shared), so the shapes are validated here — a failure means
 * data corruption, never user error (same stance as the movies store).
 */

export interface MusicQualityProfileRow {
  id: string;
  name: string;
  isDefault: boolean;
  qualities: MusicQuality[];
  upgradeAllowed: boolean;
  createdAt: Date;
}

/** A tracked track joined to its artist's profile assignment (#41). */
export interface MusicTrackCandidateRow {
  id: string;
  albumId: string;
  discNumber: number;
  trackNumber: number | null;
  title: string | null;
  durationMs: number | null;
  isrc: string | null;
  mediaItemId: string | null;
  filePath: string | null;
  /** Raw jsonb quality slot; serialized via parseMusicFileQualityOrNull. */
  quality: unknown;
  /** The artist's assigned profile; null → the seeded default. */
  artistQualityProfileId: string | null;
  /** Hierarchy context for the wanted rows (#42) — names, never ids. */
  artistName: string;
  albumTitle: string;
  /** The picture Mediarr keeps of the album (#644). */
  albumArtworkVersion: string | null;
  /** The album's own media-server item, for its artwork (#594). */
  albumMediaItemId: string | null;
  albumMediaItemThumbKey: string | null;
}

/** A track row inside an album detail (#42): no profile/artist joins. */
export type MusicAlbumTrackRow = Omit<
  MusicTrackCandidateRow,
  | 'artistQualityProfileId'
  | 'artistName'
  | 'albumTitle'
  | 'albumArtworkVersion'
  | 'albumMediaItemId'
  | 'albumMediaItemThumbKey'
> & {
  /** A scan found the file and it is still there, so a player can open it (#613). */
  canPlay: boolean;
};

/** An artist row in full MUSIC_ARTIST_DTO shape (#42 library views). */
export interface MusicArtistLibraryRow {
  id: string;
  artistMbid: string | null;
  name: string;
  sortName: string | null;
  monitored: boolean;
  path: string | null;
  qualityProfileId: string | null;
  /** Synced media-server item this artist is linked to (issue #172). */
  mediaItemId: string | null;
  /**
   * The linked item's Jellyfin/Plex primary-image tag, joined for the
   * artwork decision (#172): a link WITHOUT a thumb emits no artworkUrl.
   */
  mediaItemThumbKey: string | null;
  /** The picture Mediarr keeps of the artist (#644), and the cover that stands in for one. */
  artworkVersion: string | null;
  albumCover: { albumId: string; version: string } | null;
  createdAt: Date;
}

/** An album row in full MUSIC_ALBUM_DTO shape (#42 library views). */
export interface MusicAlbumLibraryRow {
  id: string;
  artistId: string;
  title: string;
  releaseMbid: string | null;
  releaseGroupId: string | null;
  year: number | null;
  monitored: boolean;
  mediaItemId: string | null;
  /** The linked item's primary-image tag; see MusicArtistLibraryRow (#172). */
  mediaItemThumbKey: string | null;
  /** The picture Mediarr keeps of the album (#644). */
  artworkVersion: string | null;
  /** Raw jsonb quality slot; albums carry no grade of their own (v1). */
  quality: unknown;
  createdAt: Date;
}

/** An artist on the grid, with how many albums there are and are missing (#594). */
export interface MusicArtistListRow extends MusicArtistLibraryRow {
  albumCount: number;
  missingCount: number;
}

/** An album with how much of it is there (#594). */
export interface MusicAlbumStatsRow extends MusicAlbumLibraryRow {
  trackCount: number;
  tracksWithFile: number;
  /** Held by the missing list (missingAlbums). */
  missing: boolean;
}

/** An album in a list that mixes many artists (#594). */
export interface MusicAlbumListRow extends MusicAlbumStatsRow {
  artistName: string;
}

export interface MusicLibraryStore {
  /**
   * Every track row that has a file — the has-file rule (#638, gone mark
   * #639 review), so a track whose file the scanner marked gone is no
   * candidate — the wanted candidates, by artist, album and position. A
   * search looks at the artist, album and track names. The caller grades
   * the rows, so they cannot be paged here.
   */
  listUpgradeCandidateTracks(q?: string): Promise<MusicTrackCandidateRow[]>;
  /** Every quality profile (#41); the allow-lists are validated here. */
  listQualityProfiles(): Promise<MusicQualityProfileRow[]>;
  /** Every artist, name order — the library grid (#42). A search looks at the name. */
  listArtists(query?: ListQuery): Promise<MusicArtistListRow[]>;
  /** How many artists listArtists finds across all pages. */
  countArtists(q?: string): Promise<number>;
  /** Every album, title order (#594). A search looks at the artist and album names. */
  listAlbums(query?: ListQuery): Promise<MusicAlbumListRow[]>;
  /** How many albums listAlbums finds across all pages. */
  countAlbums(q?: string): Promise<number>;
  /** The albums auto-search looks for (missingAlbums), by artist; searched like listAlbums. */
  listMissingAlbums(query?: ListQuery): Promise<MusicAlbumListRow[]>;
  /** How many albums listMissingAlbums finds across all pages. */
  countMissingAlbums(q?: string): Promise<number>;
  /**
   * One artist with its albums (#42 detail); null when the artist is
   * absent. Albums year-order with unknown years last (Postgres asc
   * default), title breaks ties.
   */
  getArtistWithAlbums(artistId: string): Promise<{
    artist: MusicArtistLibraryRow;
    albums: MusicAlbumStatsRow[];
  } | null>;
  /** One album with its tracks (#42 detail); null when the album is absent. */
  getAlbumWithTracks(albumId: string): Promise<{
    album: MusicAlbumLibraryRow;
    artistName: string;
    /** The artist's assigned profile (#41); null → the seeded default. */
    qualityProfileName: string | null;
    tracks: MusicAlbumTrackRow[];
  } | null>;
}

/**
 * Serializes the jsonb quality slot: a value that doesn't validate as
 * MUSIC_FILE_QUALITY is ungraded (null), never passed through as garbage —
 * the same never-guessed rule the movies store pins (#37).
 */
export function parseMusicFileQualityOrNull(value: unknown): MusicFileQuality | null {
  const graded = MUSIC_FILE_QUALITY.safeParse(value);
  return graded.success ? graded.data : null;
}

function parseStoredProfileQualities(id: string, value: unknown): MusicQuality[] {
  const parsed = z.array(MUSIC_QUALITY).safeParse(value);
  if (!parsed.success) {
    throw new Error(`Music quality profile ${id} has invalid stored qualities`);
  }
  return parsed.data;
}

export function toMusicTrackDto(row: Omit<MusicAlbumTrackRow, 'canPlay'>): MusicTrackDto {
  return {
    id: row.id,
    albumId: row.albumId,
    discNumber: row.discNumber,
    trackNumber: row.trackNumber,
    title: row.title,
    durationMs: row.durationMs,
    isrc: row.isrc,
    mediaItemId: row.mediaItemId,
    filePath: row.filePath,
    quality: parseMusicFileQualityOrNull(row.quality),
  };
}

export function toMusicAlbumTrackDto(row: MusicAlbumTrackRow): MusicAlbumTrackDto {
  return { ...toMusicTrackDto(row), canPlay: row.canPlay };
}

/** Wanted rows carry the hierarchy context (#42); the track fields pass through. */
export function toMusicWantedTrackDto(
  row: MusicTrackCandidateRow & Pick<MusicWantedTrackDto, 'preferredQuality'>,
): MusicWantedTrackDto {
  return {
    ...toMusicTrackDto(row),
    artistName: row.artistName,
    albumTitle: row.albumTitle,
    albumArtworkUrl:
      artworkUrl('album', row.albumId, 'cover', row.albumArtworkVersion) ??
      mediaItemUrl(row.albumMediaItemId, row.albumMediaItemThumbKey),
    preferredQuality: row.preferredQuality,
  };
}

/**
 * The media server's picture (issue #172), for titles that Mediarr keeps none
 * of: a URL only when the row is linked to a
 * synced item AND that item carries a primary image — a link without a
 * thumb must not produce a URL the proxy would 404.
 */
function mediaItemUrl(mediaItemId: string | null, thumbKey: string | null): string | null {
  return mediaItemId !== null && thumbKey !== null
    ? mediaItemArtworkPath(mediaItemId)
    : null;
}

export function toMusicArtistDto(row: MusicArtistLibraryRow): MusicArtistDto {
  return {
    id: row.id,
    artistMbid: row.artistMbid,
    name: row.name,
    sortName: row.sortName,
    monitored: row.monitored,
    path: row.path,
    qualityProfileId: row.qualityProfileId,
    artworkUrl: artistArtworkUrl({
      ...row,
      mediaItemUrl: mediaItemUrl(row.mediaItemId, row.mediaItemThumbKey),
    }),
    createdAt: row.createdAt.toISOString(),
  };
}

export function toMusicAlbumDto(row: MusicAlbumLibraryRow): MusicAlbumDto {
  return {
    id: row.id,
    artistId: row.artistId,
    title: row.title,
    releaseMbid: row.releaseMbid,
    releaseGroupId: row.releaseGroupId,
    year: row.year,
    monitored: row.monitored,
    mediaItemId: row.mediaItemId,
    artworkUrl:
      artworkUrl('album', row.id, 'cover', row.artworkVersion) ??
      mediaItemUrl(row.mediaItemId, row.mediaItemThumbKey),
    quality: parseMusicFileQualityOrNull(row.quality),
    createdAt: row.createdAt.toISOString(),
  };
}

export function toMusicLibraryArtistDto(row: MusicArtistListRow): MusicLibraryArtistDto {
  return {
    ...toMusicArtistDto(row),
    albumCount: row.albumCount,
    missingCount: row.missingCount,
  };
}

export function toMusicLibraryAlbumDto(row: MusicAlbumStatsRow): MusicLibraryAlbumDto {
  return {
    ...toMusicAlbumDto(row),
    trackCount: row.trackCount,
    tracksWithFile: row.tracksWithFile,
    missing: row.missing,
  };
}

export function toMusicAlbumListItemDto(row: MusicAlbumListRow): MusicAlbumListItemDto {
  return { ...toMusicLibraryAlbumDto(row), artistName: row.artistName };
}

const ARTIST_COLUMNS = {
  id: schema.musicArtists.id,
  artistMbid: schema.musicArtists.artistMbid,
  name: schema.musicArtists.name,
  sortName: schema.musicArtists.sortName,
  monitored: schema.musicArtists.monitored,
  path: schema.musicArtists.path,
  qualityProfileId: schema.musicArtists.qualityProfileId,
  mediaItemId: schema.musicArtists.mediaItemId,
  createdAt: schema.musicArtists.createdAt,
} as const;

const ALBUM_COLUMNS = {
  id: schema.musicAlbums.id,
  artistId: schema.musicAlbums.artistId,
  title: schema.musicAlbums.title,
  releaseMbid: schema.musicAlbums.releaseMbid,
  releaseGroupId: schema.musicAlbums.releaseGroupId,
  year: schema.musicAlbums.year,
  monitored: schema.musicAlbums.monitored,
  mediaItemId: schema.musicAlbums.mediaItemId,
  quality: schema.musicAlbums.quality,
  createdAt: schema.musicAlbums.createdAt,
} as const;

const TRACK_COLUMNS = {
  id: schema.musicTracks.id,
  albumId: schema.musicTracks.albumId,
  discNumber: schema.musicTracks.discNumber,
  trackNumber: schema.musicTracks.trackNumber,
  title: schema.musicTracks.title,
  durationMs: schema.musicTracks.durationMs,
  isrc: schema.musicTracks.isrc,
  mediaItemId: schema.musicTracks.mediaItemId,
  filePath: schema.musicTracks.filePath,
  quality: schema.musicTracks.quality,
} as const;

export function createMusicLibraryStore(db: MediarrDb): MusicLibraryStore {
  const { musicArtists, musicAlbums, musicTracks, mediaItems } = schema;

  // Counted per row in the select, so a page counts only its own rows.
  const albumsOfArtist = (condition?: SQL) =>
    sql<number>`${db
      .select({ count: count(musicAlbums.id) })
      .from(musicAlbums)
      .where(and(eq(musicAlbums.artistId, musicArtists.id), condition))}`.mapWith(Number);
  const tracksOfAlbum = (condition?: SQL) =>
    sql<number>`${db
      .select({ count: count(musicTracks.id) })
      .from(musicTracks)
      .where(and(eq(musicTracks.albumId, musicAlbums.id), condition))}`.mapWith(Number);

  /** Albums with their artist and how much of them is there. */
  function selectAlbums() {
    return db
      .select({
        ...ALBUM_COLUMNS,
        mediaItemThumbKey: mediaItems.thumbKey,
        artworkVersion: artworkVersion('album', 'cover'),
        artistName: musicArtists.name,
        trackCount: tracksOfAlbum(),
        // The has-file rule (#638, with the gone mark of #639 review): a
        // track whose library file the scanner marked gone is not counted
        // as there.
        tracksWithFile: tracksOfAlbum(trackHasFile()),
        missing: sql<boolean>`${missingAlbums(db)}`,
      })
      .from(musicAlbums)
      .innerJoin(musicArtists, eq(musicAlbums.artistId, musicArtists.id))
      .leftJoin(mediaItems, eq(musicAlbums.mediaItemId, mediaItems.id));
  }

  const albumMatches = (q?: string) => containsText(q, musicArtists.name, musicAlbums.title);

  async function countAlbumsWhere(condition?: SQL): Promise<number> {
    const [row] = await db
      .select({ count: count() })
      .from(musicAlbums)
      .innerJoin(musicArtists, eq(musicAlbums.artistId, musicArtists.id))
      .where(condition);
    return row?.count ?? 0;
  }

  return {
    async listUpgradeCandidateTracks(q) {
      const rows = await db
        .select({
          ...TRACK_COLUMNS,
          artistQualityProfileId: schema.musicArtists.qualityProfileId,
          // Hierarchy context (#42): the wanted rows render artist/album
          // names — track titles are nullable and meaningless alone.
          artistName: schema.musicArtists.name,
          albumTitle: schema.musicAlbums.title,
          albumArtworkVersion: artworkVersion('album', 'cover'),
          albumMediaItemId: schema.musicAlbums.mediaItemId,
          albumMediaItemThumbKey: schema.mediaItems.thumbKey,
        })
        .from(schema.musicTracks)
        .innerJoin(
          schema.musicAlbums,
          eq(schema.musicTracks.albumId, schema.musicAlbums.id),
        )
        .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
        .leftJoin(schema.mediaItems, eq(schema.musicAlbums.mediaItemId, schema.mediaItems.id))
        .where(
          and(
            // The has-file rule (#638, with the gone mark of #639 review):
            // a track whose file the scanner marked gone is no candidate —
            // there is nothing on disk to upgrade.
            trackHasFile(),
            containsText(
              q,
              schema.musicArtists.name,
              schema.musicAlbums.title,
              schema.musicTracks.title,
            ),
          ),
        )
        .orderBy(
          asc(schema.musicArtists.name),
          asc(schema.musicAlbums.title),
          asc(schema.musicTracks.discNumber),
          asc(schema.musicTracks.trackNumber),
          asc(schema.musicTracks.id),
        );
      // The candidate row type keeps filePath nullable (the DTO contract),
      // so the SQL filter's output is already type-honest — no cast.
      return rows;
    },

    async listQualityProfiles() {
      const rows = await db
        .select()
        .from(schema.qualityProfiles)
        .where(eq(schema.qualityProfiles.module, 'music'));
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        isDefault: row.isDefault,
        qualities: parseStoredProfileQualities(row.id, row.qualities),
        upgradeAllowed: row.upgradeAllowed,
        createdAt: row.createdAt,
      }));
    },

    async listArtists(query = {}) {
      // Name order matches the movies grid (#38); the web UI owns any
      // further display ordering. The left join feeds the artwork decision
      // (#172) — an unlinked artist simply joins to nothing.
      return onPage(
        db
          .select({
            ...ARTIST_COLUMNS,
            mediaItemThumbKey: schema.mediaItems.thumbKey,
            artworkVersion: artworkVersion('artist', 'cover'),
            albumCover: artistAlbumCover(),
            albumCount: albumsOfArtist(),
            missingCount: albumsOfArtist(missingAlbums(db)),
          })
          .from(schema.musicArtists)
          .leftJoin(schema.mediaItems, eq(schema.musicArtists.mediaItemId, schema.mediaItems.id))
          .where(containsText(query.q, schema.musicArtists.name))
          .orderBy(asc(schema.musicArtists.name), asc(schema.musicArtists.id))
          .$dynamic(),
        query,
      );
    },

    async countArtists(q) {
      return db.$count(schema.musicArtists, containsText(q, schema.musicArtists.name));
    },

    async listAlbums(query = {}) {
      return onPage(
        selectAlbums()
          .where(albumMatches(query.q))
          .orderBy(asc(musicAlbums.title), asc(musicAlbums.id))
          .$dynamic(),
        query,
      );
    },

    async countAlbums(q) {
      return countAlbumsWhere(albumMatches(q));
    },

    async listMissingAlbums(query = {}) {
      return onPage(
        selectAlbums()
          .where(and(missingAlbums(db), albumMatches(query.q)))
          .orderBy(asc(musicArtists.name), asc(musicAlbums.title), asc(musicAlbums.id))
          .$dynamic(),
        query,
      );
    },

    async countMissingAlbums(q) {
      return countAlbumsWhere(and(missingAlbums(db), albumMatches(q)));
    },

    async getArtistWithAlbums(artistId) {
      const [artist] = await db
        .select({
          ...ARTIST_COLUMNS,
          mediaItemThumbKey: schema.mediaItems.thumbKey,
          artworkVersion: artworkVersion('artist', 'cover'),
          albumCover: artistAlbumCover(),
        })
        .from(schema.musicArtists)
        .leftJoin(schema.mediaItems, eq(schema.musicArtists.mediaItemId, schema.mediaItems.id))
        .where(eq(schema.musicArtists.id, artistId))
        .limit(1);
      if (artist === undefined) {
        return null;
      }
      // Year order with unknown years last (Postgres asc default); the
      // web UI owns any further display ordering.
      const albums = await selectAlbums()
        .where(eq(schema.musicAlbums.artistId, artistId))
        .orderBy(asc(schema.musicAlbums.year), asc(schema.musicAlbums.title));
      return { artist, albums };
    },

    async getAlbumWithTracks(albumId) {
      const [row] = await db
        .select({
          album: {
            ...ALBUM_COLUMNS,
            mediaItemThumbKey: schema.mediaItems.thumbKey,
            artworkVersion: artworkVersion('album', 'cover'),
          },
          artistName: schema.musicArtists.name,
          qualityProfileName: schema.qualityProfiles.name,
        })
        .from(schema.musicAlbums)
        .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
        .leftJoin(
          schema.qualityProfiles,
          eq(schema.musicArtists.qualityProfileId, schema.qualityProfiles.id),
        )
        .leftJoin(schema.mediaItems, eq(schema.musicAlbums.mediaItemId, schema.mediaItems.id))
        .where(eq(schema.musicAlbums.id, albumId))
        .limit(1);
      if (row === undefined) {
        return null;
      }
      // Track order is the physical one: disc, then position; null track
      // numbers sort last within their disc (Postgres asc default).
      const tracks = await db
        .select({ ...TRACK_COLUMNS, canPlay: trackCanPlay() })
        .from(schema.musicTracks)
        .where(eq(schema.musicTracks.albumId, albumId))
        .orderBy(asc(schema.musicTracks.discNumber), asc(schema.musicTracks.trackNumber));
      return { ...row, tracks };
    },
  };
}