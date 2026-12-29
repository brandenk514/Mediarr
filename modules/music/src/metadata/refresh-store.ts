import { and, eq, gte, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { DatePrecision } from '@mediarr/shared';

/**
 * Minimal persistence surface the music metadata-refresh engine (#596)
 * needs, so the sweep logic is testable without a live Postgres — same
 * pattern as MovieRefreshStore (#36).
 */

/** An album row the refresh sweep can work with: its release-group key. */
export interface MusicRefreshRow {
  id: string;
  /** Non-null by construction — the store lists matched albums only. */
  releaseGroupId: string;
}

/**
 * The release-date columns a run may write; a successful run writes both,
 * null included, so a withdrawn or moved date follows the provider.
 */
export interface AlbumReleaseDateValues {
  firstReleaseDate: string | null;
  firstReleasePrecision: DatePrecision | null;
}

export interface MusicRefreshStore {
  /**
   * Every album with a MusicBrainz release-group id, in title order. With
   * `cutoffDay` (YYYY-MM-DD, #596 review's daily scope) only the albums
   * worth a daily look: the ones with no release date, or with one on or
   * after the cutoff — a date in the future or a recent one can still be
   * corrected. The albums with an older date wait for the full sweep.
   */
  listAlbumsWithReleaseGroup(cutoffDay?: string): Promise<MusicRefreshRow[]>;
  /**
   * Writes the release date fetched for `releaseGroupId`. False — without
   * writing — when the album no longer carries that id: a re-match during
   * a refresh run must not get the old match's date (#519's guard, the
   * movie form of it).
   */
  updateAlbumReleaseDate(
    albumId: string,
    releaseGroupId: string,
    values: AlbumReleaseDateValues,
  ): Promise<boolean>;
}

export function createMusicRefreshStore(db: MediarrDb): MusicRefreshStore {
  return {
    async listAlbumsWithReleaseGroup(cutoffDay) {
      // or()/isNull() are typed undefined-only-when-empty, so the array
      // carries that: and() drops the undefined when there is no cutoff.
      const conditions: Array<SQL | undefined> = [isNotNull(schema.musicAlbums.releaseGroupId)];
      if (cutoffDay !== undefined) {
        // YYYY-MM-DD strings sort chronologically, so the bound compares
        // directly; the dateless albums are always in scope.
        conditions.push(
          or(isNull(schema.musicAlbums.firstReleaseDate), gte(schema.musicAlbums.firstReleaseDate, cutoffDay)),
        );
      }
      const rows = await db
        .select({
          id: schema.musicAlbums.id,
          releaseGroupId: schema.musicAlbums.releaseGroupId,
        })
        .from(schema.musicAlbums)
        // and()/or() are typed undefined-only-when-empty; every condition is a literal.
        .where(and(...conditions) as SQL)
        .orderBy(schema.musicAlbums.title);
      // The isNotNull filter can't narrow the Drizzle row type; the JS
      // filter both enforces it and gives TS the non-null release-group id.
      return rows
        .filter((row) => row.releaseGroupId !== null)
        .map((row) => ({ id: row.id, releaseGroupId: row.releaseGroupId as string }));
    },

    async updateAlbumReleaseDate(albumId, releaseGroupId, values) {
      const [updated] = await db
        .update(schema.musicAlbums)
        .set(values)
        .where(
          and(
            eq(schema.musicAlbums.id, albumId),
            eq(schema.musicAlbums.releaseGroupId, releaseGroupId),
          ),
        )
        .returning({ id: schema.musicAlbums.id });
      return updated !== undefined;
    },
  };
}