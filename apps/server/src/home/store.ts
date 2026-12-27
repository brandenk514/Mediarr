import { and, desc, eq, exists, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { MOVIE_FILE_QUALITY, type HomeFeaturedDto, type HomeTitleDto } from '@mediarr/shared';
import { createTitleStore, type VideoRow } from '../titles/store.js';

/**
 * The titles added last, per module (#587).
 *
 * "Added" is the media server's date of the newest thing in a title, so a new
 * episode brings its series to the front. A title the media server has not
 * picked up yet counts from when Mediarr first saw it, as in the statistics
 * (#510). Titles without a file are not in the library and are left out.
 *
 * Home is opened all the time, so none of this may read a whole library. The
 * dated titles come from walking the media server's items from the newest on,
 * which stops once the row is full; the rest are read from the few rows that
 * have no media-server item. Only then are the chosen titles looked up.
 */

const { mediaItems, mediaLibraries, mediaServers } = schema;
const { tvSeries, tvSeasons, tvEpisodes, movies } = schema;
const { musicAlbums, musicTracks, bookBooks, bookEditions } = schema;

/** One title of a row, with what the service needs to pick the featured one. */
export interface HomeEntry {
  addedAt: Date;
  title: HomeTitleDto;
  /** How it looks when featured; null when it can't be, for lack of a backdrop. */
  featured: HomeFeaturedDto | null;
}

/** Each returns the newest titles of one module, newest first. */
export interface HomeStore {
  recentSeries(count: number): Promise<HomeEntry[]>;
  recentMovies(count: number): Promise<HomeEntry[]>;
  recentAlbums(count: number): Promise<HomeEntry[]>;
  recentBooks(count: number): Promise<HomeEntry[]>;
  hasMediaServer(): Promise<boolean>;
}

/** An item of the media server, as the title it belongs to. */
interface Added {
  titleId: string;
  /** Null when the media server didn't give a date. */
  addedAt: Date | null;
}

/** The first walk covers a few seasons' worth of episodes; most need no second. */
const FIRST_WALK = 200;
const WALK_GROWTH = 10;

/**
 * Of the titles with a file the media server doesn't have, only this many are
 * checked for others it does have. The limit also keeps Postgres from
 * checking every title in the library first.
 */
const UNLINKED_WALK = 1000;

/**
 * The newest `count` titles of one library. A walk that ends in one long
 * season holds too few titles, so it is repeated further down the library.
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

/** Null for a title that can't be featured, for lack of a backdrop. */
function featuredFrom<Kind extends 'series' | 'movie'>(
  row: VideoRow<Kind>,
  facts: Pick<HomeFeaturedDto, 'seasons' | 'resolution'>,
): HomeFeaturedDto | null {
  if (row.backdropUrlLarge === null) return null;
  const { kind, id, title, year } = row.title;
  return { kind, id, title, year, overview: row.overview, artworkUrl: row.backdropUrlLarge, ...facts };
}

export function createHomeStore(db: MediarrDb): HomeStore {
  const titles = createTitleStore(db);

  /**
   * The newest titles of a module. `walk` lists one library's items from the
   * newest on; `unlinked` lists the titles without a media-server item.
   */
  async function newest(
    moduleId: string,
    count: number,
    walk: (libraryId: string, limit: number) => Promise<Added[]>,
    unlinked: (limit: number) => Promise<Added[]>,
  ): Promise<Added[]> {
    const libraries = await db
      .select({ id: mediaLibraries.id })
      .from(mediaLibraries)
      .where(eq(mediaLibraries.moduleId, moduleId));
    const lists = await Promise.all([
      unlinked(count),
      ...libraries.map(({ id }) => newestTitles((limit) => walk(id, limit), count)),
    ]);
    return mergeNewest(lists, count);
  }

  /** The chosen titles with their details, in the order they were chosen. */
  function entries<Row extends { title: HomeTitleDto; createdAt: Date }>(
    added: Added[],
    rows: Row[],
    featured: (row: Row) => HomeFeaturedDto | null = () => null,
  ): HomeEntry[] {
    const byId = new Map(rows.map((row) => [row.title.id, row]));
    return added.flatMap(({ titleId, addedAt }) => {
      const row = byId.get(titleId);
      // Deleted between the two queries.
      if (!row) return [];
      return [{ addedAt: addedAt ?? row.createdAt, title: row.title, featured: featured(row) }];
    });
  }

  // Matches the index on (media_library_id, added_at), null dates included.
  const newestItemFirst = sql`${mediaItems.addedAt} desc nulls last`;

  /** Seasons with an episode to watch, per series; specials are no season. */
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
          or(isNotNull(tvEpisodes.filePath), isNotNull(tvEpisodes.mediaItemId)),
        ),
      )
      .groupBy(tvSeasons.seriesId);
    return new Map(rows.map((row) => [row.seriesId, row.seasons]));
  }

  return {
    async recentSeries(count) {
      const added = await newest(
        'tv',
        count,
        (libraryId, limit) =>
          db
            .select({ titleId: tvSeasons.seriesId, addedAt: mediaItems.addedAt })
            .from(mediaItems)
            .innerJoin(tvEpisodes, eq(tvEpisodes.mediaItemId, mediaItems.id))
            .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
            .where(eq(mediaItems.mediaLibraryId, libraryId))
            .orderBy(newestItemFirst)
            .limit(limit),
        (limit) => {
          const withFile = db
            .selectDistinct({ titleId: tvSeries.id, addedAt: tvSeries.createdAt })
            .from(tvEpisodes)
            .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
            .innerJoin(tvSeries, eq(tvSeries.id, tvSeasons.seriesId))
            .where(and(isNull(tvEpisodes.mediaItemId), isNotNull(tvEpisodes.filePath)))
            .orderBy(desc(tvSeries.createdAt))
            .limit(UNLINKED_WALK)
            .as('with_file');
          return db
            .select({ titleId: withFile.titleId, addedAt: withFile.addedAt })
            .from(withFile)
            // One linked episode is enough to date the whole series.
            .where(sql`not exists (
              select 1 from tv_seasons s join tv_episodes e on e.season_id = s.id
              where s.series_id = ${withFile.titleId} and e.media_item_id is not null
            )`)
            .orderBy(desc(withFile.addedAt))
            .limit(limit);
        },
      );
      if (added.length === 0) return [];
      const ids = added.map((item) => item.titleId);
      const [rows, seasons] = await Promise.all([titles.series(ids), seasonCounts(ids)]);
      return entries(added, rows, (row) =>
        featuredFrom(row, { seasons: seasons.get(row.title.id) ?? 0, resolution: null }),
      );
    },

    async recentMovies(count) {
      const added = await newest(
        'movies',
        count,
        (libraryId, limit) =>
          db
            .select({ titleId: movies.id, addedAt: mediaItems.addedAt })
            .from(mediaItems)
            .innerJoin(movies, eq(movies.mediaItemId, mediaItems.id))
            .where(eq(mediaItems.mediaLibraryId, libraryId))
            .orderBy(newestItemFirst)
            .limit(limit),
        (limit) =>
          db
            .select({ titleId: movies.id, addedAt: movies.createdAt })
            .from(movies)
            .where(and(isNull(movies.mediaItemId), isNotNull(movies.filePath)))
            .orderBy(desc(movies.createdAt))
            .limit(limit),
      );
      if (added.length === 0) return [];
      const rows = await titles.movies(added.map((item) => item.titleId));
      return entries(added, rows, (row) =>
        featuredFrom(row, {
          seasons: null,
          resolution: MOVIE_FILE_QUALITY.safeParse(row.quality).data?.resolution ?? null,
        }),
      );
    },

    async recentAlbums(count) {
      const added = await newest(
        'music',
        count,
        (libraryId, limit) =>
          db
            .select({ titleId: musicAlbums.id, addedAt: mediaItems.addedAt })
            .from(mediaItems)
            .innerJoin(musicAlbums, eq(musicAlbums.mediaItemId, mediaItems.id))
            .where(eq(mediaItems.mediaLibraryId, libraryId))
            .orderBy(newestItemFirst)
            .limit(limit),
        (limit) =>
          db
            .select({ titleId: musicAlbums.id, addedAt: musicAlbums.createdAt })
            .from(musicAlbums)
            .where(
              and(
                isNull(musicAlbums.mediaItemId),
                exists(
                  db
                    .select({ id: musicTracks.id })
                    .from(musicTracks)
                    .where(
                      and(
                        eq(musicTracks.albumId, musicAlbums.id),
                        or(isNotNull(musicTracks.filePath), isNotNull(musicTracks.mediaItemId)),
                      ),
                    ),
                ),
              ),
            )
            .orderBy(desc(musicAlbums.createdAt))
            .limit(limit),
      );
      return entries(added, await titles.albums(added.map((item) => item.titleId)));
    },

    async recentBooks(count) {
      const added = await newest(
        'books',
        count,
        (libraryId, limit) =>
          db
            .select({ titleId: bookEditions.bookId, addedAt: mediaItems.addedAt })
            .from(mediaItems)
            .innerJoin(bookEditions, eq(bookEditions.mediaItemId, mediaItems.id))
            .where(eq(mediaItems.mediaLibraryId, libraryId))
            .orderBy(newestItemFirst)
            .limit(limit),
        (limit) => {
          const withFile = db
            .selectDistinct({ titleId: bookBooks.id, addedAt: bookBooks.createdAt })
            .from(bookEditions)
            .innerJoin(bookBooks, eq(bookBooks.id, bookEditions.bookId))
            .where(and(isNull(bookEditions.mediaItemId), isNotNull(bookEditions.filePath)))
            .orderBy(desc(bookBooks.createdAt))
            .limit(UNLINKED_WALK)
            .as('with_file');
          return db
            .select({ titleId: withFile.titleId, addedAt: withFile.addedAt })
            .from(withFile)
            .where(sql`not exists (
              select 1 from book_editions ed
              where ed.book_id = ${withFile.titleId} and ed.media_item_id is not null
            )`)
            .orderBy(desc(withFile.addedAt))
            .limit(limit);
        },
      );
      return entries(added, await titles.books(added.map((item) => item.titleId)));
    },

    async hasMediaServer() {
      const [row] = await db.select({ id: mediaServers.id }).from(mediaServers).limit(1);
      return row !== undefined;
    },
  };
}
