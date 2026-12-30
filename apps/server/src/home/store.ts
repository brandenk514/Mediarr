import { and, desc, eq, gt, inArray, isNotNull, isNull, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { editionHasFile } from '@mediarr/module-books';
import { movieHasFile } from '@mediarr/module-movies';
import { albumHasFile } from '@mediarr/module-music';
import { tvEpisodeHasFile } from '@mediarr/module-tv';
import {
  MOVIE_FILE_QUALITY,
  type HomeFeaturedDto,
  type HomeTitleDto,
} from '@mediarr/shared';
import { createTitleStore, type VideoRow } from '../titles/store.js';

/**
 * The titles added last, per module (#587, reworked by #638).
 *
 * "Added" is the media server's date of the newest thing in a title, copied
 * onto the module's own rows at link time (#638), so a new episode brings its
 * series to the front. A title the media server has not picked up yet counts
 * from when Mediarr first saw it, as in the statistics (#510). Titles without
 * a file are not in the library and are left out.
 *
 * Home is opened all the time, so none of this may read a whole library. The
 * dated titles come from walking the module's own added_at column from the
 * newest on — a partial index backs every walk, and it stops once the row is
 * full; the rest are the few rows that carry a file but no date yet, read
 * with each module's has-file rule (#638). Only then are the chosen titles
 * looked up.
 */

const { mediaServers } = schema;
const { tvSeries, tvSeasons, tvEpisodes, movies } = schema;
const { musicAlbums, bookBooks, bookEditions } = schema;

/** The title across the top, before it is known what Play starts. */
export type FeaturedTitle = Omit<HomeFeaturedDto, 'play'>;

/** One title of a row, with what the service needs to pick the featured one. */
export interface HomeEntry {
  addedAt: Date;
  title: HomeTitleDto;
  /** How it looks when featured; null when it can't be, for lack of a backdrop. */
  featured: FeaturedTitle | null;
}

/** Each returns the newest titles of one module, newest first. */
export interface HomeStore {
  recentSeries(count: number): Promise<HomeEntry[]>;
  recentMovies(count: number): Promise<HomeEntry[]>;
  recentAlbums(count: number): Promise<HomeEntry[]>;
  recentBooks(count: number): Promise<HomeEntry[]>;
  /** How a title looks when featured; null when it can't be, or is gone. */
  featured(kind: FeaturedTitle['kind'], id: string): Promise<FeaturedTitle | null>;
  hasMediaServer(): Promise<boolean>;
}

/** A title with the date it was added, as the row that carries it. */
interface Added {
  titleId: string;
  /** Null when nothing dated the title; the entry falls back to created_at. */
  addedAt: Date | null;
}

/** The first walk covers a few seasons' worth of episodes; most need no second. */
const FIRST_WALK = 200;
const WALK_GROWTH = 10;

/**
 * Of the titles that carry a file but no date yet, only this many are read.
 * The limit also keeps Postgres from checking every title in the library
 * first.
 */
const UNLINKED_WALK = 1000;

/**
 * The newest `count` titles of one module. A walk that ends in one long
 * season holds too few titles, so it is repeated further down the ordering.
 */
export async function newestTitles(
  walk: (limit: number) => Promise<Added[]>,
  count: number,
): Promise<Added[]> {
  for (let limit = FIRST_WALK; ; limit *= WALK_GROWTH) {
    const items = await walk(limit);
    const titles = new Map<string, Added>();
    for (const item of items) {
      if (!titles.has(item.titleId)) titles.set(item.titleId, item);
    }
    if (titles.size >= count || items.length < limit) {
      return [...titles.values()].slice(0, count);
    }
  }
}

function time(date: Date | null): number {
  return date?.getTime() ?? Number.NEGATIVE_INFINITY;
}

/** Newest first; a title in two libraries counts from its newest copy. */
export function mergeNewest(lists: Added[][], count: number): Added[] {
  const titles = new Map<string, Added>();
  for (const item of lists.flat()) {
    const known = titles.get(item.titleId);
    if (!known || time(item.addedAt) > time(known.addedAt)) titles.set(item.titleId, item);
  }
  return [...titles.values()].sort((a, b) => time(b.addedAt) - time(a.addedAt)).slice(0, count);
}

/**
 * The order of the dated walks, spelled as the added_at indexes are built.
 * A plain `desc` means nulls first: Postgres then sorts the whole table, even
 * though the walks leave the nulls out.
 */
function newestFirst(addedAt: AnyColumn): SQL {
  return sql`${addedAt} desc nulls last`;
}

/** Null for a title that can't be featured, for lack of a backdrop. */
function featuredFrom<Kind extends 'series' | 'movie'>(
  row: VideoRow<Kind>,
  facts: Pick<HomeFeaturedDto, 'seasons' | 'resolution'>,
): FeaturedTitle | null {
  if (row.backdropUrlLarge === null) return null;
  const { kind, id, tmdbId, title, year } = row.title;
  return { kind, id, tmdbId, title, year, overview: row.overview, artworkUrl: row.backdropUrlLarge, ...facts };
}

const featuredSeries = (row: VideoRow<'series'>, seasons: Map<string, number>) =>
  featuredFrom(row, { seasons: seasons.get(row.title.id) ?? 0, resolution: null });

const featuredMovie = (row: VideoRow<'movie'> & { quality: unknown }) =>
  featuredFrom(row, {
    seasons: null,
    resolution: MOVIE_FILE_QUALITY.safeParse(row.quality).data?.resolution ?? null,
  });

export function createHomeStore(db: MediarrDb): HomeStore {
  const titles = createTitleStore(db);

  /**
   * The newest titles of a module (#638): `walk` lists the module's own rows
   * that carry a date from the newest on; `undated` lists the titles that
   * carry a file but no date yet.
   */
  async function newest(
    count: number,
    walk: (limit: number) => Promise<Added[]>,
    undated: (limit: number) => Promise<Added[]>,
  ): Promise<Added[]> {
    const [dated, rest] = await Promise.all([newestTitles(walk, count), undated(count)]);
    return mergeNewest([dated, rest], count);
  }

  /** The chosen titles with their details, in the order they were chosen. */
  function entries<Row extends { title: HomeTitleDto; createdAt: Date }>(
    added: Added[],
    rows: Row[],
    featured: (row: Row) => FeaturedTitle | null = () => null,
  ): HomeEntry[] {
    const byId = new Map(rows.map((row) => [row.title.id, row]));
    return added.flatMap(({ titleId, addedAt }) => {
      const row = byId.get(titleId);
      // Deleted between the two queries.
      if (!row) return [];
      return [{ addedAt: addedAt ?? row.createdAt, title: row.title, featured: featured(row) }];
    });
  }

  /**
   * Seasons with an episode to watch — #638's has-file rule — per series;
   * specials are no season.
   */
  async function seasonCounts(seriesIds: string[]) {
    const rows = await db
      .select({
        seriesId: tvSeasons.seriesId,
        seasons: sql<number>`count(distinct ${tvSeasons.id})`.mapWith(Number),
      })
      .from(tvSeasons)
      .innerJoin(tvEpisodes, eq(tvEpisodes.seasonId, tvSeasons.id))
      .where(
        and(
          inArray(tvSeasons.seriesId, seriesIds),
          gt(tvSeasons.seasonNumber, 0),
          tvEpisodeHasFile(),
        ),
      )
      .groupBy(tvSeasons.seriesId);
    return new Map(rows.map((row) => [row.seriesId, row.seasons]));
  }

  return {
    async recentSeries(count) {
      const added = await newest(
        count,
        // The dated walk: the newest linked episodes on, along the partial
        // index on added_at — a series counts from its newest episode's date.
        (limit) =>
          db
            .select({ titleId: tvSeasons.seriesId, addedAt: tvEpisodes.addedAt })
            .from(tvEpisodes)
            .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
            .where(isNotNull(tvEpisodes.addedAt))
            .orderBy(newestFirst(tvEpisodes.addedAt))
            .limit(limit),
        (limit) => {
          const withFile = db
            .selectDistinct({ titleId: tvSeries.id, addedAt: tvSeries.createdAt })
            .from(tvEpisodes)
            .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
            .innerJoin(tvSeries, eq(tvSeries.id, tvSeasons.seriesId))
            .where(and(tvEpisodeHasFile(), isNull(tvEpisodes.addedAt)))
            .orderBy(desc(tvSeries.createdAt))
            .limit(UNLINKED_WALK)
            .as('with_file');
          return db
            .select({ titleId: withFile.titleId, addedAt: withFile.addedAt })
            .from(withFile)
            // One dated episode is enough to date the whole series.
            .where(sql`not exists (
              select 1 from tv_seasons s join tv_episodes e on e.season_id = s.id
              where s.series_id = ${withFile.titleId} and e.added_at is not null
            )`)
            .orderBy(desc(withFile.addedAt))
            .limit(limit);
        },
      );
      if (added.length === 0) return [];
      const ids = added.map((item) => item.titleId);
      const [rows, seasons] = await Promise.all([titles.series(ids), seasonCounts(ids)]);
      return entries(added, rows, (row) => featuredSeries(row, seasons));
    },

    async recentMovies(count) {
      const added = await newest(
        count,
        (limit) =>
          db
            .select({ titleId: movies.id, addedAt: movies.addedAt })
            .from(movies)
            .where(isNotNull(movies.addedAt))
            .orderBy(newestFirst(movies.addedAt))
            .limit(limit),
        (limit) =>
          db
            .select({ titleId: movies.id, addedAt: movies.createdAt })
            .from(movies)
            .where(and(movieHasFile(), isNull(movies.addedAt)))
            .orderBy(desc(movies.createdAt))
            .limit(limit),
      );
      if (added.length === 0) return [];
      const rows = await titles.movies(added.map((item) => item.titleId));
      return entries(added, rows, featuredMovie);
    },

    async recentAlbums(count) {
      const added = await newest(
        count,
        (limit) =>
          db
            .select({ titleId: musicAlbums.id, addedAt: musicAlbums.addedAt })
            .from(musicAlbums)
            .where(isNotNull(musicAlbums.addedAt))
            .orderBy(newestFirst(musicAlbums.addedAt))
            .limit(limit),
        (limit) =>
          db
            .select({ titleId: musicAlbums.id, addedAt: musicAlbums.createdAt })
            .from(musicAlbums)
            .where(and(albumHasFile(db), isNull(musicAlbums.addedAt)))
            .orderBy(desc(musicAlbums.createdAt))
            .limit(limit),
      );
      return entries(added, await titles.albums(added.map((item) => item.titleId)));
    },

    async recentBooks(count) {
      const added = await newest(
        count,
        (limit) =>
          db
            .select({ titleId: bookEditions.bookId, addedAt: bookEditions.addedAt })
            .from(bookEditions)
            .where(isNotNull(bookEditions.addedAt))
            .orderBy(newestFirst(bookEditions.addedAt))
            .limit(limit),
        (limit) => {
          const withFile = db
            .selectDistinct({ titleId: bookBooks.id, addedAt: bookBooks.createdAt })
            .from(bookEditions)
            .innerJoin(bookBooks, eq(bookBooks.id, bookEditions.bookId))
            .where(and(editionHasFile(), isNull(bookEditions.addedAt)))
            .orderBy(desc(bookBooks.createdAt))
            .limit(UNLINKED_WALK)
            .as('with_file');
          return db
            .select({ titleId: withFile.titleId, addedAt: withFile.addedAt })
            .from(withFile)
            // One dated edition is enough to date the whole book.
            .where(sql`not exists (
              select 1 from book_editions ed
              where ed.book_id = ${withFile.titleId} and ed.added_at is not null
            )`)
            .orderBy(desc(withFile.addedAt))
            .limit(limit);
        },
      );
      return entries(added, await titles.books(added.map((item) => item.titleId)));
    },

    async featured(kind, id) {
      if (kind === 'movie') {
        const [movie] = await titles.movies([id]);
        return movie === undefined ? null : featuredMovie(movie);
      }
      const [[series], seasons] = await Promise.all([titles.series([id]), seasonCounts([id])]);
      return series === undefined ? null : featuredSeries(series, seasons);
    },

    async hasMediaServer() {
      const [row] = await db.select({ id: mediaServers.id }).from(mediaServers).limit(1);
      return row !== undefined;
    },
  };
}
