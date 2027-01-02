/**
 * Text search over the whole library, behind the search in the web app (#588)
 * and the MCP search_library tool (#217).
 *
 * Parameterized case-insensitive LIKE queries over the title-bearing
 * tables, one per entity type, each capped at the caller's limit and ranked
 * by how well the title matches. The lists on the library pages search one
 * module at a time, through the module stores (#395).
 */
import { and, eq, exists, ilike, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { escapeLikePattern, schema, type MediarrDb } from '@mediarr/db';
import type { LibrarySearchHit, LibrarySearchResponse } from '@mediarr/shared';

/** The modules a library search can cover — the tracked media types. */
export type LibrarySearchModule = 'tv' | 'movies' | 'music' | 'books' | 'audiobooks';

export interface LibrarySearchInput {
  query: string;
  /** Narrow the search to one module; absent searches the default set below. */
  module?: LibrarySearchModule;
  /** Max hits per entity type. */
  limit: number;
}

export interface LibrarySearch {
  search(input: LibrarySearchInput): Promise<LibrarySearchResponse>;
}

/**
 * How well a title matches: 0 for the whole title, 1 for a prefix, 2 for a
 * match anywhere else. The limit cuts each group after sorting, so without
 * this rank a short title ("It") loses its place to every longer title that
 * happens to contain it and sorts earlier.
 */
export function matchRank(column: AnyColumn, query: string): SQL {
  const literal = escapeLikePattern(query);
  return sql`case when ${ilike(column, literal)} then 0 when ${ilike(column, `${literal}%`)} then 1 else 2 end`;
}

interface HitGroup {
  hits: LibrarySearchHit[];
  truncated: boolean;
}

/** Cuts rows fetched with limit + 1 back to the limit; the extra row proves there was more. */
export function capGroup(hits: LibrarySearchHit[], limit: number): HitGroup {
  return { hits: hits.slice(0, limit), truncated: hits.length > limit };
}

/**
 * The name rule of the audiobook search (#411 review): a name with at least
 * one book linked to it is a hit. An edit that changes a credit leaves the
 * old name behind, and a search hit should lead to a library that holds it
 * — the module's name lists keep the same rule.
 */
function namedByBooks(
  db: MediarrDb,
  link: typeof schema.audiobookBookAuthors | typeof schema.audiobookBookSeries,
  entity: SQL,
): SQL {
  return sql<boolean>`${exists(
    db.select({ id: link.bookId }).from(link).where(entity),
  )}`;
}

export function createDbLibrarySearch(db: MediarrDb): LibrarySearch {
  return {
    async search({ query, module, limit }) {
      // The default stays the four modules the MCP search_library tool
      // answers (#217). The REST search service answers the same four: the
      // audiobook kinds wait for #413 to draw their pages, so the search
      // answers no kind it cannot route (#411 review), and the MCP search
      // grows them with #430.
      const modules: LibrarySearchModule[] =
        module === undefined ? ['tv', 'movies', 'music', 'books'] : [module];
      const groups = await Promise.all(
        modules.map((mod) => searchModule(db, mod, query, limit)),
      );
      const flat = groups.flat();
      return {
        results: flat.flatMap((group) => group.hits),
        truncated: flat.some((group) => group.truncated),
      };
    },
  };
}

/**
 * One module's hits, grouped by entity type and ordered by match rank, then
 * title, within each group: the top-level entities first (series, movies,
 * artists, authors), then the child entities that carry their parent's name
 * as context.
 */
async function searchModule(
  db: MediarrDb,
  mod: LibrarySearchModule,
  query: string,
  limit: number,
): Promise<HitGroup[]> {
  const pattern = `%${escapeLikePattern(query)}%`;
  switch (mod) {
    case 'tv': {
      const rows = await db
        .select({
          id: schema.tvSeries.id,
          title: schema.tvSeries.title,
          monitored: schema.tvSeries.monitored,
        })
        .from(schema.tvSeries)
        .where(ilike(schema.tvSeries.title, pattern))
        .orderBy(matchRank(schema.tvSeries.title, query), schema.tvSeries.title)
        .limit(limit + 1);
      const hits = rows.map((row): LibrarySearchHit => ({
        module: 'tv',
        type: 'series',
        id: row.id,
        title: row.title,
        context: null,
        year: null,
        monitored: row.monitored,
      }));
      return [capGroup(hits, limit)];
    }
    case 'movies': {
      const rows = await db
        .select({
          id: schema.movies.id,
          title: schema.movies.title,
          year: schema.movies.year,
          monitored: schema.movies.monitored,
        })
        .from(schema.movies)
        .where(ilike(schema.movies.title, pattern))
        .orderBy(matchRank(schema.movies.title, query), schema.movies.title)
        .limit(limit + 1);
      const hits = rows.map((row): LibrarySearchHit => ({
        module: 'movies',
        type: 'movie',
        id: row.id,
        title: row.title,
        context: null,
        year: row.year,
        monitored: row.monitored,
      }));
      return [capGroup(hits, limit)];
    }
    case 'music': {
      const [artists, albums] = await Promise.all([
        db
          .select({
            id: schema.musicArtists.id,
            title: schema.musicArtists.name,
            monitored: schema.musicArtists.monitored,
          })
          .from(schema.musicArtists)
          .where(ilike(schema.musicArtists.name, pattern))
          .orderBy(matchRank(schema.musicArtists.name, query), schema.musicArtists.name)
          .limit(limit + 1),
        db
          .select({
            id: schema.musicAlbums.id,
            title: schema.musicAlbums.title,
            year: schema.musicAlbums.year,
            monitored: schema.musicAlbums.monitored,
            context: schema.musicArtists.name,
          })
          .from(schema.musicAlbums)
          .innerJoin(schema.musicArtists, eq(schema.musicAlbums.artistId, schema.musicArtists.id))
          .where(ilike(schema.musicAlbums.title, pattern))
          .orderBy(matchRank(schema.musicAlbums.title, query), schema.musicAlbums.title)
          .limit(limit + 1),
      ]);
      return [
        capGroup(
          artists.map((row) => ({
            module: 'music' as const,
            type: 'artist' as const,
            id: row.id,
            title: row.title,
            context: null,
            year: null,
            monitored: row.monitored,
          })),
          limit,
        ),
        capGroup(
          albums.map((row) => ({
            module: 'music' as const,
            type: 'album' as const,
            id: row.id,
            title: row.title,
            context: row.context,
            year: row.year,
            monitored: row.monitored,
          })),
          limit,
        ),
      ];
    }
    case 'books': {
      const [authors, books] = await Promise.all([
        db
          .select({
            id: schema.bookAuthors.id,
            title: schema.bookAuthors.name,
            monitored: schema.bookAuthors.monitored,
          })
          .from(schema.bookAuthors)
          .where(ilike(schema.bookAuthors.name, pattern))
          .orderBy(matchRank(schema.bookAuthors.name, query), schema.bookAuthors.name)
          .limit(limit + 1),
        db
          .select({
            id: schema.bookBooks.id,
            title: schema.bookBooks.title,
            year: schema.bookBooks.year,
            monitored: schema.bookBooks.monitored,
            context: schema.bookAuthors.name,
          })
          .from(schema.bookBooks)
          .innerJoin(schema.bookAuthors, eq(schema.bookBooks.authorId, schema.bookAuthors.id))
          .where(ilike(schema.bookBooks.title, pattern))
          .orderBy(matchRank(schema.bookBooks.title, query), schema.bookBooks.title)
          .limit(limit + 1),
      ]);
      return [
        capGroup(
          authors.map((row) => ({
            module: 'books' as const,
            type: 'author' as const,
            id: row.id,
            title: row.title,
            context: null,
            year: null,
            monitored: row.monitored,
          })),
          limit,
        ),
        capGroup(
          books.map((row) => ({
            module: 'books' as const,
            type: 'book' as const,
            id: row.id,
            title: row.title,
            context: row.context,
            year: row.year,
            monitored: row.monitored,
          })),
          limit,
        ),
      ];
    }
    case 'audiobooks': {
      // The names first — an author or a series is its own hit — then the
      // books, which carry their first author's name as context. The names
      // answer only with a book behind them (#411 review). The authors and
      // series answer no monitored: monitoring arrives with #416, and a
      // false until then says so (#588's hit shape).
      const [authors, series, books] = await Promise.all([
        db
          .select({
            id: schema.audiobookAuthors.id,
            title: schema.audiobookAuthors.name,
          })
          .from(schema.audiobookAuthors)
          .where(
            and(
              ilike(schema.audiobookAuthors.name, pattern),
              namedByBooks(
                db,
                schema.audiobookBookAuthors,
                eq(schema.audiobookBookAuthors.authorId, schema.audiobookAuthors.id),
              ),
            ),
          )
          .orderBy(matchRank(schema.audiobookAuthors.name, query), schema.audiobookAuthors.name)
          .limit(limit + 1),
        db
          .select({
            id: schema.audiobookSeries.id,
            title: schema.audiobookSeries.name,
          })
          .from(schema.audiobookSeries)
          .where(
            and(
              ilike(schema.audiobookSeries.name, pattern),
              namedByBooks(
                db,
                schema.audiobookBookSeries,
                eq(schema.audiobookBookSeries.seriesId, schema.audiobookSeries.id),
              ),
            ),
          )
          .orderBy(matchRank(schema.audiobookSeries.name, query), schema.audiobookSeries.name)
          .limit(limit + 1),
        db
          .select({
            id: schema.audiobooks.id,
            title: schema.audiobooks.title,
            monitored: schema.audiobooks.monitored,
            // The published year at the precision the providers report
            // (#596); a date column answers it through its first characters.
            year: sql<number | null>`(extract(year from ${schema.audiobooks.publishDate}))::int`,
            context: sql<string | null>`(
              select credit.name
              from audiobook_book_authors link
              join audiobook_authors credit on credit.id = link.author_id
              where link.book_id = ${schema.audiobooks.id}
              order by link.position nulls last, credit.name
              limit 1
            )`,
          })
          .from(schema.audiobooks)
          .where(ilike(schema.audiobooks.title, pattern))
          .orderBy(matchRank(schema.audiobooks.title, query), schema.audiobooks.title)
          .limit(limit + 1),
      ]);
      return [
        capGroup(
          authors.map((row) => ({
            module: 'audiobooks' as const,
            type: 'audiobookAuthor' as const,
            id: row.id,
            title: row.title,
            context: null,
            year: null,
            monitored: false,
          })),
          limit,
        ),
        capGroup(
          series.map((row) => ({
            module: 'audiobooks' as const,
            type: 'audiobookSeries' as const,
            id: row.id,
            title: row.title,
            context: null,
            year: null,
            monitored: false,
          })),
          limit,
        ),
        capGroup(
          books.map((row) => ({
            module: 'audiobooks' as const,
            type: 'audiobook' as const,
            id: row.id,
            title: row.title,
            context: row.context,
            year: row.year,
            monitored: row.monitored,
          })),
          limit,
        ),
      ];
    }
  }
}