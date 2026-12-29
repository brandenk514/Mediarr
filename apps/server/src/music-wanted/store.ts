import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { containsText, schema, type MediarrDb } from '@mediarr/db';
import { albumLacksFiles, missingAlbums, trackHasFile } from '@mediarr/module-music';
import {
  ASKED_AT,
  askedFor,
  dueForSearch,
  longestWaitingFirst,
  type WantedGetStore,
} from '../wanted-search/queue.js';

/**
 * Persistence surface for the wanted-album sweep (#161): which albums are
 * incomplete and when the sweep last looked at each. Mirrors the
 * wanted-movie store (#145) — but music's library is hierarchical and its
 * files live on the tracks, so "missing" is a track-level check the store
 * answers with EXISTS subqueries. Never-searched albums sort first
 * (coalesced to -infinity), then least-recently-searched, then oldest
 * tracked — the same backlog-rotation posture as the other sweeps.
 */
export interface MusicWantedRow {
  albumId: string;
  albumTitle: string;
  artistName: string;
  /** The artist's assigned profile; null → the module's default (#41). */
  artistQualityProfileId: string | null;
  lastWantedSearchAt: Date | null;
}

export interface MusicWantedStore extends WantedGetStore<MusicWantedRow> {
  /**
   * Incomplete albums eligible for a search: monitored (artist AND album,
   * like TV's series and episode, #297), not matched to a
   * synced media-server item — the same missing definition the movie
   * sweep uses (#26's posture: media-item-linked rows are managed by the
   * sync/attribution flow, never auto-searched) — and carrying at least
   * one track without a file, or no tracks at all (a synced container
   * without track items is missing too). Album rows arrive with their
   * tracks when import and sync create them together, and file-less when
   * the MCP add flow seeds them (#219), so a file-less track — or a
   * track-less album — IS the missing state; a complete album is never
   * re-searched —
   * below-cutoff upgrades stay manual, like #145. Not searched within
   * the cooldown; never-searched albums sort first, so a backlog of
   * unmatchable releases can't starve the queue.
   * `excludeIds` are left out before the limit applies: dropped after it,
   * they would keep their place at the front and crowd out the rest (#294).
   */
  listWanted(
    cooldownBefore: Date,
    limit: number,
    excludeIds: ReadonlySet<string>,
  ): Promise<MusicWantedRow[]>;
  /** Stamps the search time so the cooldown applies; empty input is a no-op. */
  markSearched(albumIds: string[], at: Date): Promise<void>;
}

export function createMusicWantedStore(db: MediarrDb): MusicWantedStore {
  const albums = schema.musicAlbums;
  const artists = schema.musicArtists;
  const files = schema.musicTracks;
  const columns = {
    albumId: albums.id,
    albumTitle: albums.title,
    artistName: artists.name,
    artistQualityProfileId: artists.qualityProfileId,
    lastWantedSearchAt: albums.lastWantedSearchAt,
  };

  return {
    async listWanted(cooldownBefore, limit, excludeIds) {
      return db
        .select(columns)
        .from(albums)
        .innerJoin(artists, eq(albums.artistId, artists.id))
        .where(
          and(
            missingAlbums(db),
            dueForSearch(albums, cooldownBefore, excludeIds),
          ),
        )
        .orderBy(longestWaitingFirst(albums), asc(albums.createdAt))
        .limit(limit);
    },

    async getTarget(id) {
      const [found] = await db
        .select({ row: columns, lacksFile: sql<boolean>`${albumLacksFiles(db)}` })
        .from(albums)
        .innerJoin(artists, eq(albums.artistId, artists.id))
        .where(eq(albums.id, id))
        .limit(1);
      if (found === undefined) {
        return null;
      }
      const graded = await db
        .select({ quality: files.quality })
        .from(files)
        .where(and(eq(files.albumId, id), trackHasFile()));
      return { ...found, qualities: graded.map(({ quality }) => quality) };
    },

    async ask({ q }, _now, searchedBefore, excludeIds) {
      const asked = await db
        .update(albums)
        .set({ lastWantedSearchAt: ASKED_AT })
        .where(
          inArray(
            albums.id,
            db
              .select({ id: albums.id })
              .from(albums)
              .innerJoin(artists, eq(albums.artistId, artists.id))
              .where(
                and(
                  missingAlbums(db),
                  containsText(q, artists.name, albums.title),
                  dueForSearch(albums, searchedBefore, excludeIds),
                ),
              ),
          ),
        )
        .returning({ id: albums.id });
      return asked.length;
    },

    async askedIds() {
      const rows = await db
        .select({ id: albums.id })
        .from(albums)
        .innerJoin(artists, eq(albums.artistId, artists.id))
        .where(and(missingAlbums(db), askedFor(albums)));
      return rows.map(({ id }) => id);
    },

    async markSearched(albumIds, at) {
      if (albumIds.length === 0) {
        return;
      }
      await db
        .update(albums)
        .set({ lastWantedSearchAt: at })
        .where(inArray(albums.id, albumIds));
    },
  };
}