import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/**
 * The write surface the add-artist flow needs (M16 slice D2, issue #219):
 * the MCP add_artist tool tracks a provider item that no media-server sync
 * or import has ever seen, and seeds the artist's release groups as
 * file-less monitored albums. Kept interface-first so the service logic is
 * testable without a live Postgres — same pattern as TvAddStore (#218).
 */

/** The columns an added artist row carries: the provider key + display name. */
export interface MusicTrackedArtistInsert {
  artistMbid: string;
  /** The provider's name — the wanted sweep matches releases against it. */
  name: string;
  /** MusicBrainz sort name; null when the provider reports none. */
  sortName: string | null;
}

/** The columns a seeded album row carries: the release-group ref's. */
export interface MusicSeededAlbumInsert {
  artistId: string;
  title: string;
  releaseGroupId: string;
}

export interface MusicAddStore {
  /**
   * The tracked artist holding a provider id, if any — the idempotency
   * lookup the add flow answers `created: false` from.
   */
  findByMbid(artistMbid: string): Promise<{ id: string } | null>;
  /**
   * Tracked artists with this exact name and no provider id yet: the
   * library may already hold the artist the add asks for.
   */
  findUnmatchedByName(name: string): Promise<{ id: string }[]>;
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
   * The release-group MBIDs this artist's albums already carry — the seed's
   * dedupe set, so re-adding an artist never duplicates an album. The
   * release_group_id column is indexed but not unique (editions of one
   * album share a group), so the dedupe is a check, not a constraint.
   */
  listSeededReleaseGroupIds(artistId: string): Promise<string[]>;
  /**
   * Inserts a file-less, monitored album from a release-group ref. The year
   * stays null — the ref carries none and the wanted-album sweep (#161)
   * has no year rule — and a zero-track album IS the sweep's missing
   * definition, so the seeded album enters auto-search immediately.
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
        .where(and(eq(schema.musicArtists.name, name), isNull(schema.musicArtists.artistMbid)));
    },

    async insertTracked(row) {
      const [created] = await db
        .insert(schema.musicArtists)
        .values({
          artistMbid: row.artistMbid,
          name: row.name,
          sortName: row.sortName,
          monitored: true,
        })
        .onConflictDoNothing({ target: schema.musicArtists.artistMbid })
        .returning({ id: schema.musicArtists.id });
      return created ?? null;
    },

    async listSeededReleaseGroupIds(artistId) {
      const rows = await db
        .select({ releaseGroupId: schema.musicAlbums.releaseGroupId })
        .from(schema.musicAlbums)
        .where(
          and(
            eq(schema.musicAlbums.artistId, artistId),
            isNotNull(schema.musicAlbums.releaseGroupId),
          ),
        );
      return rows
        .map((row) => row.releaseGroupId)
        .filter((releaseGroupId): releaseGroupId is string => releaseGroupId !== null);
    },

    async insertSeededAlbum(row) {
      await db.insert(schema.musicAlbums).values({
        artistId: row.artistId,
        title: row.title,
        releaseGroupId: row.releaseGroupId,
        monitored: true,
      });
    },
  };
}