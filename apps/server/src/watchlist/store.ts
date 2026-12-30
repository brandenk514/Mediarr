import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { containsText, onPage, schema, type MediarrDb } from '@mediarr/db';
import {
  WATCHLIST_LIMIT,
  type ListQuery,
  type MediaRequestModule,
  type WatchlistTitle,
} from '@mediarr/shared';
import type { TitleDetails } from '../titles/lookup.js';

const { watchlistTitles, users, movies, tvSeries } = schema;

export interface WatchlistRow extends WatchlistTitle, TitleDetails {
  addedAt: Date;
}

export type AddOutcome =
  | 'added'
  /** It was there before. */
  | 'on_list'
  | 'full'
  /** The user was deleted in the meantime. */
  | 'no_user';

/** Every method is about the list of one user, and takes whose first. */
export interface WatchlistStore {
  /** The last added first, and how many match on all pages. */
  list(
    userId: string,
    filter: ListQuery & { modules: MediaRequestModule[] },
  ): Promise<{ rows: WatchlistRow[]; total: number }>;
  ids(userId: string): Promise<WatchlistTitle[]>;
  has(userId: string, title: WatchlistTitle): Promise<boolean>;
  /** Keeps the place of a title that is on the list already. */
  add(
    userId: string,
    title: WatchlistTitle & TitleDetails & { addedAt?: Date },
  ): Promise<AddOutcome>;
  /** Answers what it removed; null when the title was not on the list. */
  remove(userId: string, title: WatchlistTitle): Promise<WatchlistRow | null>;
  /** What the library knows about a title; null when it is not in there. */
  libraryDetails(title: WatchlistTitle): Promise<TitleDetails | null>;
}

function toRow(row: typeof watchlistTitles.$inferSelect): WatchlistRow {
  const { title, year, releaseDate, posterUrl, backdropPath, addedAt } = row;
  return {
    // Only these two are ever written, until #616.
    module: row.module as MediaRequestModule,
    tmdbId: Number(row.providerId),
    ...{ title, year, releaseDate, posterUrl, backdropPath, addedAt },
  };
}

export function createWatchlistStore(db: MediarrDb): WatchlistStore {
  const ofUser = (userId: string) => eq(watchlistTitles.userId, userId);
  const isTitle = (userId: string, { module, tmdbId }: WatchlistTitle) =>
    and(
      ofUser(userId),
      eq(watchlistTitles.module, module),
      eq(watchlistTitles.providerId, String(tmdbId)),
    );

  return {
    async list(userId, { modules, q, ...page }) {
      const where = and(
        ofUser(userId),
        inArray(watchlistTitles.module, modules),
        containsText(q, watchlistTitles.title),
      );
      const [rows, [all]] = await Promise.all([
        onPage(
          db
            .select()
            .from(watchlistTitles)
            .where(where)
            .orderBy(desc(watchlistTitles.addedAt), desc(watchlistTitles.id))
            .$dynamic(),
          page,
        ),
        db.select({ total: count() }).from(watchlistTitles).where(where),
      ]);
      return { rows: rows.map(toRow), total: all?.total ?? 0 };
    },

    async ids(userId) {
      const rows = await db.select().from(watchlistTitles).where(ofUser(userId));
      return rows.map(toRow).map(({ module, tmdbId }) => ({ module, tmdbId }));
    },

    async has(userId, title) {
      const rows = await db
        .select({ id: watchlistTitles.id })
        .from(watchlistTitles)
        .where(isTitle(userId, title));
      return rows.length > 0;
    },

    add: (userId, { tmdbId, ...title }) =>
      db.transaction(async (tx) => {
        // One at a time per user, so that two titles cannot both take the last place.
        const [user] = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.id, userId))
          .for('no key update');
        if (user === undefined) return 'no_user';
        const [known] = await tx
          .select({ id: watchlistTitles.id })
          .from(watchlistTitles)
          .where(isTitle(userId, { module: title.module, tmdbId }));
        if (known !== undefined) return 'on_list';
        const [all] = await tx
          .select({ total: count() })
          .from(watchlistTitles)
          .where(ofUser(userId));
        if ((all?.total ?? 0) >= WATCHLIST_LIMIT) return 'full';
        await tx.insert(watchlistTitles).values({ ...title, userId, providerId: String(tmdbId) });
        return 'added';
      }),

    async remove(userId, title) {
      const [removed] = await db.delete(watchlistTitles).where(isTitle(userId, title)).returning();
      return removed === undefined ? null : toRow(removed);
    },

    async libraryDetails({ module, tmdbId }) {
      if (module === 'movies') {
        const [movie] = await db.select().from(movies).where(eq(movies.tmdbId, tmdbId));
        if (movie === undefined) return null;
        const { title, year, theatricalReleaseDate, posterUrl, backdropPath } = movie;
        return { title, year, releaseDate: theatricalReleaseDate, posterUrl, backdropPath };
      }
      const [series] = await db.select().from(tvSeries).where(eq(tvSeries.tmdbId, tmdbId));
      if (series === undefined) return null;
      const { title, firstAiredAt, posterUrl, backdropPath } = series;
      const releaseDate = firstAiredAt?.toISOString().slice(0, 10) ?? null;
      const year = firstAiredAt?.getUTCFullYear() ?? null;
      return { title, year, releaseDate, posterUrl, backdropPath };
    },
  };
}
