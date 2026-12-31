import { and, eq, inArray, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { toPlacedName, type DatePrecision } from '@mediarr/shared';
import type { TrackedAlbum } from './album-seeds.js';

/**
 * The write surface the add-artist flow needs (M16 slice D2, issue #219):
 * the MCP add_artist tool tracks a provider item that no media-server sync
 * or import has ever seen, and seeds the artist's release groups as
 * file-less monitored albums. Kept interface-first so the service logic is
 * testable without a live Postgres — same pattern as TvAddStore (#218).
 */

/** The columns an added artist row carries: the provider key + display name. */
export interface MusicTrackedArtistInsert {
  /** The id for the row, for who stores it first (#616); a new one without it. */
  id?: string | undefined;
  artistMbid: string;
  /** The provider's name — the wanted sweep matches releases against it. */
  name: string;
  /** MusicBrainz sort name; null when the provider reports none. */
  sortName: string | null;
}

/** The columns a seeded album row carries: the release-group ref's. */
export interface MusicSeededAlbumInsert {
  /** Whether Mediarr looks for it, which it does unless this says otherwise (#645). */
  monitored?: boolean | undefined;
  /** As for the artist. */
  id?: string | undefined;
  artistId: string;
  title: string;
  releaseGroupId: string;
  /**
   * The group's first-release date, parsed to a calendar day (#596
   * review): the calendar places the album the day it is added, without
   * waiting for the next metadata refresh. Null when the ref carries no
   * date or the date is unparseable.
   */
  firstReleaseDate: string | null;
  /** The precision `firstReleaseDate` was reported at; null with it. */
  firstReleasePrecision: DatePrecision | null;
}

export interface MusicAddStore {
  /**
   * The tracked artist holding a provider id, if any — the idempotency
   * lookup the add flow answers `created: false` from.
   */
  findByMbid(artistMbid: string): Promise<{ id: string } | null>;
  /**
   * Tracked artists with this name and no provider id yet: the library may
   * already hold the artist the add asks for. An artist imported from a
   * folder carries the name as a path can hold it, so that form counts too.
   */
  findUnmatchedByName(name: string): Promise<{ id: string }[]>;
  /** The wanted sweep skips every album of an artist who is not monitored. */
  isArtistMonitored(artistId: string): Promise<boolean>;
  /**
   * Inserts a provider-tracked, monitored artist with no file backing.
   * Null when another row already holds the id: the unique index on
   * artist_mbid makes a concurrent add a no-op, never a constraint crash.
   * Everything else stays at its schema default — the quality profile is
   * null (the module default applies), the path null until a home is
   * assigned, and the seeded albums give the artist its wanted entries.
   */
  insertTracked(row: MusicTrackedArtistInsert): Promise<{ id: string } | null>;
  /**
   * The artist's albums, which the seeding compares the discography with.
   * The release_group_id column is indexed but not unique (editions of one
   * album share a group), so nothing but that comparison stops a duplicate.
   */
  listAlbums(artistId: string): Promise<TrackedAlbum[]>;
  /**
   * Inserts a file-less, monitored album from a release-group ref, carrying
   * the ref's first-release date for the calendar (#596 review). The year
   * stays null — the wanted-album sweep (#161) has no year rule — and a
   * zero-track album IS the sweep's missing definition, so the seeded
   * album enters auto-search immediately.
   */
  insertSeededAlbum(row: MusicSeededAlbumInsert): Promise<void>;
}

export function createMusicAddStore(db: MediarrDb): MusicAddStore {
  return {
    async findByMbid(artistMbid) {
      const [row] = await db
        .select({ id: schema.musicArtists.id })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.artistMbid, artistMbid))
        .limit(1);
      return row ?? null;
    },

    async findUnmatchedByName(name) {
      return db
        .select({ id: schema.musicArtists.id })
        .from(schema.musicArtists)
        .where(
          and(
            inArray(schema.musicArtists.name, [name, toPlacedName(name)]),
            isNull(schema.musicArtists.artistMbid),
          ),
        );
    },

    async isArtistMonitored(artistId) {
      const [row] = await db
        .select({ monitored: schema.musicArtists.monitored })
        .from(schema.musicArtists)
        .where(eq(schema.musicArtists.id, artistId))
        .limit(1);
      return row?.monitored ?? false;
    },

    async insertTracked(row) {
      const [created] = await db
        .insert(schema.musicArtists)
        .values({
          id: row.id,
          artistMbid: row.artistMbid,
          name: row.name,
          sortName: row.sortName,
          monitored: true,
        })
        .onConflictDoNothing({ target: schema.musicArtists.artistMbid })
        .returning({ id: schema.musicArtists.id });
      return created ?? null;
    },

    async listAlbums(artistId) {
      return db
        .select({
          id: schema.musicAlbums.id,
          title: schema.musicAlbums.title,
          releaseGroupId: schema.musicAlbums.releaseGroupId,
          year: schema.musicAlbums.year,
        })
        .from(schema.musicAlbums)
        .where(eq(schema.musicAlbums.artistId, artistId));
    },

    async insertSeededAlbum(row) {
      await db.insert(schema.musicAlbums).values({
        id: row.id,
        artistId: row.artistId,
        title: row.title,
        releaseGroupId: row.releaseGroupId,
        // The group's first-release date, so the calendar (#596) places
        // the album without waiting for the next metadata refresh
        // (#596 review).
        firstReleaseDate: row.firstReleaseDate,
        firstReleasePrecision: row.firstReleasePrecision,
        monitored: row.monitored ?? true,
      });
    },
  };
}