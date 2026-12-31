import { and, asc, eq, gte, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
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
 * An album row the release-group backfill (#642) can work with: the names
 * it searches MusicBrainz by — the artist's name as the library spells it,
 * the album's title — and the tracked year the clear-match rule breaks
 * ties with.
 */
export interface MusicUnmatchedAlbumRow {
  id: string;
  title: string;
  artistName: string;
  year: number | null;
}

/**
 * The release-date columns a run may write; a successful run writes both,
 * null included, so a withdrawn or moved date follows the provider.
 */
export interface AlbumReleaseDateValues {
  firstReleaseDate: string | null;
  firstReleasePrecision: DatePrecision | null;
}

/**
 * A place in the albums by the time they came into the library: all up to this
 * one are done. The time is Postgres's own text, because a Date would drop its
 * microseconds and find the same album again.
 */
export interface AddedAlbumsCursor {
  createdAt: string;
  id: string;
}

export interface MusicRefreshStore {
  /** The next albums after `after`, in the order in which they were added. */
  listAddedAlbums(after: AddedAlbumsCursor, limit: number): Promise<AddedAlbumsCursor[]>;
  /**
   * Every album with a MusicBrainz release-group id, in title order. With
   * `cutoffDay` (YYYY-MM-DD, #596 review's daily scope) only the albums
   * worth a daily look: the ones with no release date, or with one whose
   * period reaches the cutoff — a date in the future or a recent one can
   * still be corrected, and a month- or year-precision date counts as its
   * period's last day, so an album announced for "2027" stays in the
   * daily scope until that year is over (#596 review). The albums with an
   * older date wait for the full sweep. With `albumIds` only those of them
   * that have no date yet.
   */
  listAlbumsWithReleaseGroup(
    cutoffDay?: string,
    albumIds?: readonly string[],
  ): Promise<MusicRefreshRow[]>;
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
  /**
   * Every album WITHOUT a release-group id, in title order (#642): the
   * albums identification filled from tags and MusicBrainz has not keyed
   * yet. The backfill takes a daily run's share from it. With `albumIds` only
   * those among them.
   */
  listAlbumsWithoutReleaseGroup(albumIds?: readonly string[]): Promise<MusicUnmatchedAlbumRow[]>;
  /**
   * Gives an album its release-group id, only when it carries none and no
   * other album holds it (#642's conflict guard, the artist form of it):
   * the column is indexed, not unique, and two rows sharing an id would
   * make the by-id lookup a coin flip. Resolves true when THIS call wrote
   * the id.
   */
  setAlbumReleaseGroup(albumId: string, releaseGroupId: string): Promise<boolean>;
}

export function createMusicRefreshStore(db: MediarrDb): MusicRefreshStore {
  return {
    async listAddedAlbums(after, limit) {
      const { id, createdAt } = schema.musicAlbums;
      return db
        .select({ id, createdAt: sql<string>`${createdAt}::text` })
        .from(schema.musicAlbums)
        .where(sql`(${createdAt}, ${id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`)
        .orderBy(asc(createdAt), asc(id))
        .limit(limit);
    },

    async listAlbumsWithReleaseGroup(cutoffDay, albumIds) {
      // or()/isNull() are typed undefined-only-when-empty, so the array
      // carries that: and() drops the undefined when there is no cutoff.
      const conditions: Array<SQL | undefined> = [isNotNull(schema.musicAlbums.releaseGroupId)];
      if (cutoffDay !== undefined) {
        // A month- or year-precision date is stored as the first day of
        // its period (#596 review): an album announced for "2027" sits as
        // 2027-01-01 and would leave the daily scope on January 15 — the
        // full date would never be fetched when it is announced, and
        // nothing starts the full refresh by itself. The cutoff therefore
        // compares with the END of the period the precision names — the
        // year's or the month's last day — not the stored first day. A
        // day-precision date, or any other precision value, compares as
        // the day itself; the dateless albums are always in scope.
        const periodEnd = sql`case
          when ${schema.musicAlbums.firstReleasePrecision} = 'year' then (date_trunc('year', ${schema.musicAlbums.firstReleaseDate}) + interval '1 year' - interval '1 day')::date
          when ${schema.musicAlbums.firstReleasePrecision} = 'month' then (date_trunc('month', ${schema.musicAlbums.firstReleaseDate}) + interval '1 month' - interval '1 day')::date
          else ${schema.musicAlbums.firstReleaseDate}
        end`;
        conditions.push(
          or(isNull(schema.musicAlbums.firstReleaseDate), gte(periodEnd, cutoffDay)),
        );
      }
      if (albumIds !== undefined) {
        conditions.push(
          inArray(schema.musicAlbums.id, [...albumIds]),
          isNull(schema.musicAlbums.firstReleaseDate),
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

    async listAlbumsWithoutReleaseGroup(albumIds) {
      return db
        .select({
          id: schema.musicAlbums.id,
          title: schema.musicAlbums.title,
          artistName: schema.musicArtists.name,
          year: schema.musicAlbums.year,
        })
        .from(schema.musicAlbums)
        .innerJoin(
          schema.musicArtists,
          eq(schema.musicAlbums.artistId, schema.musicArtists.id),
        )
        .where(
          and(
            isNull(schema.musicAlbums.releaseGroupId),
            albumIds && inArray(schema.musicAlbums.id, [...albumIds]),
          ),
        )
        .orderBy(schema.musicAlbums.title);
    },

    async setAlbumReleaseGroup(albumId, releaseGroupId) {
      // The conflict check first (#642): another album already holding the
      // id is this album's match stale or the id mis-attributed, and a
      // second row with it would make the by-id lookup a coin flip.
      const [conflict] = await db
        .select({ id: schema.musicAlbums.id })
        .from(schema.musicAlbums)
        .where(
          and(
            eq(schema.musicAlbums.releaseGroupId, releaseGroupId),
            ne(schema.musicAlbums.id, albumId),
          ),
        )
        .limit(1);
      if (conflict !== undefined) {
        return false;
      }
      const [updated] = await db
        .update(schema.musicAlbums)
        .set({ releaseGroupId })
        .where(
          and(eq(schema.musicAlbums.id, albumId), isNull(schema.musicAlbums.releaseGroupId)),
        )
        .returning({ id: schema.musicAlbums.id });
      return updated !== undefined;
    },
  };
}